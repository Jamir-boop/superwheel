// SPDX-License-Identifier: GPL-2.0-or-later

#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/keysym.h>
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define DOUBLE_CLICK_MS 400
#define DRAG_THRESHOLD 8

typedef struct {
    Window client;
    Window frame;
} WindowBinding;

static Display *display;
static Window root;
static WindowBinding *bindings;
static unsigned long binding_count;
static unsigned int num_lock_mask;
static Atom net_active_window;
static Atom net_client_list;
static Atom net_close_window;
static Atom net_wm_state;
static Atom net_wm_state_maximized_horz;
static Atom net_wm_state_maximized_vert;
static Atom net_wm_moveresize;
static Atom gtk_show_window_menu;
static Window pressed_client;
static Window clicked_client;
static Time press_time;
static Time click_time;
static int press_x;
static int press_y;
static int click_x;
static int click_y;
static int second_click;

extern Bool XTestFakeKeyEvent(Display *, unsigned int, Bool, unsigned long);

static int ignore_x_error(Display *unused_display, XErrorEvent *unused_error)
{
    (void)unused_display;
    (void)unused_error;
    return 0;
}

static unsigned int find_num_lock_mask(void)
{
    XModifierKeymap *map = XGetModifierMapping(display);
    KeyCode num_lock = XKeysymToKeycode(display, XK_Num_Lock);
    unsigned int mask = 0;

    if (!map)
        return 0;

    for (int modifier = 0; modifier < 8; modifier++) {
        for (int key = 0; key < map->max_keypermod; key++) {
            if (map->modifiermap[modifier * map->max_keypermod + key] == num_lock)
                mask = 1U << modifier;
        }
    }

    XFreeModifiermap(map);
    return mask;
}

static Window top_level_frame(Window window)
{
    Window current = window;

    for (;;) {
        Window returned_root;
        Window parent;
        Window *children = NULL;
        unsigned int child_count;

        if (!XQueryTree(display, current, &returned_root, &parent,
                        &children, &child_count))
            break;
        if (children)
            XFree(children);
        if (parent == root || parent == None)
            break;
        current = parent;
    }

    return current;
}

static void grab_window(Window window)
{
    unsigned int locks[] = {0, LockMask, num_lock_mask,
                            LockMask | num_lock_mask};

    for (unsigned int button = Button1; button <= Button3; button++) {
        for (unsigned int i = 0; i < sizeof(locks) / sizeof(locks[0]); i++) {
            XGrabButton(display, button, Mod4Mask | locks[i], window, False,
                        ButtonPressMask | ButtonReleaseMask | ButtonMotionMask,
                        GrabModeAsync, GrabModeAsync, None, None);
        }
    }
}

static void refresh_windows(void)
{
    Atom actual_type;
    int actual_format;
    unsigned long count;
    unsigned long remaining;
    unsigned char *data = NULL;

    for (unsigned long i = 0; i < binding_count; i++) {
        XUngrabButton(display, AnyButton, AnyModifier, bindings[i].client);
        if (bindings[i].frame != bindings[i].client)
            XUngrabButton(display, AnyButton, AnyModifier, bindings[i].frame);
    }
    free(bindings);
    bindings = NULL;
    binding_count = 0;

    if (XGetWindowProperty(display, root, net_client_list, 0, 0x7fffffff,
                           False, XA_WINDOW, &actual_type, &actual_format,
                           &count, &remaining, &data) != Success ||
        actual_type != XA_WINDOW || actual_format != 32) {
        if (data)
            XFree(data);
        return;
    }

    bindings = calloc(count, sizeof(*bindings));
    if (!bindings) {
        XFree(data);
        return;
    }

    Window *windows = (Window *)data;
    for (unsigned long i = 0; i < count; i++) {
        Window frame = top_level_frame(windows[i]);
        bindings[binding_count++] = (WindowBinding){windows[i], frame};
        grab_window(windows[i]);
        if (frame != windows[i])
            grab_window(frame);
    }

    XFree(data);
    XSync(display, False);
}

static Window client_for_event(Window event_window)
{
    for (unsigned long i = 0; i < binding_count; i++) {
        if (bindings[i].client == event_window || bindings[i].frame == event_window)
            return bindings[i].client;
    }
    return None;
}

static void send_message(Window client, Atom type,
                         long d0, long d1, long d2, long d3, long d4)
{
    XEvent event = {0};
    event.xclient.type = ClientMessage;
    event.xclient.display = display;
    event.xclient.window = client;
    event.xclient.message_type = type;
    event.xclient.format = 32;
    event.xclient.data.l[0] = d0;
    event.xclient.data.l[1] = d1;
    event.xclient.data.l[2] = d2;
    event.xclient.data.l[3] = d3;
    event.xclient.data.l[4] = d4;
    XSendEvent(display, root, False,
               SubstructureRedirectMask | SubstructureNotifyMask, &event);
}

static int is_double_click(Window first_client, Time first_time,
                           int first_x, int first_y,
                           Window next_client, Time next_time,
                           int next_x, int next_y)
{
    uint32_t elapsed = (uint32_t)next_time - (uint32_t)first_time;

    return first_client == next_client && elapsed <= DOUBLE_CLICK_MS &&
           abs(next_x - first_x) <= DRAG_THRESHOLD &&
           abs(next_y - first_y) <= DRAG_THRESHOLD;
}

static void cancel_overlay_key(void)
{
    KeyCode control = XKeysymToKeycode(display, XK_Control_L);
    XTestFakeKeyEvent(display, control, True, 0);
    XTestFakeKeyEvent(display, control, False, 0);
}

static void handle_button_press(const XButtonEvent *button)
{
    Window client = client_for_event(button->window);
    if (client == None)
        return;

    send_message(client, net_active_window, 1, button->time, 0, 0, 0);
    cancel_overlay_key();

    if (button->button == Button1) {
        second_click = is_double_click(
            clicked_client, click_time, click_x, click_y,
            client, button->time, button->x_root, button->y_root);
        clicked_client = None;
        pressed_client = client;
        press_time = button->time;
        press_x = button->x_root;
        press_y = button->y_root;
    } else if (button->button == Button2) {
        send_message(client, net_close_window, button->time, 1, 0, 0, 0);
    } else if (button->button == Button3) {
        XUngrabPointer(display, button->time);
        send_message(client, gtk_show_window_menu,
                     0, button->x_root, button->y_root, 0, 0);
    }

    XFlush(display);
}

static void handle_motion(const XMotionEvent *motion)
{
    if (pressed_client == None ||
        (abs(motion->x_root - press_x) <= DRAG_THRESHOLD &&
         abs(motion->y_root - press_y) <= DRAG_THRESHOLD))
        return;

    Window client = pressed_client;
    pressed_client = None;
    clicked_client = None;
    second_click = 0;
    XUngrabPointer(display, motion->time);
    send_message(client, net_wm_moveresize,
                 press_x, press_y, 8, Button1, 1);
    XFlush(display);
}

static void handle_button_release(const XButtonEvent *button)
{
    if (button->button != Button1 || pressed_client == None)
        return;

    if (second_click) {
        send_message(pressed_client, net_wm_state, 2,
                     net_wm_state_maximized_horz,
                     net_wm_state_maximized_vert, 1, 0);
        clicked_client = None;
    } else {
        clicked_client = pressed_client;
        click_time = press_time;
        click_x = press_x;
        click_y = press_y;
    }
    pressed_client = None;
    second_click = 0;
    XFlush(display);
}

int main(int argc, char **argv)
{
    const char *session = getenv("XDG_SESSION_TYPE");
    int check_only = argc == 2 && strcmp(argv[1], "--check") == 0;

    if (argc > 2 || (argc == 2 && !check_only)) {
        fprintf(stderr, "Usage: %s [--check]\n", argv[0]);
        return 2;
    }
    if (session && strcmp(session, "x11") != 0) {
        fprintf(stderr, "superwheel-window-helper requires an X11 session\n");
        return 1;
    }

    display = XOpenDisplay(NULL);
    if (!display) {
        fprintf(stderr, "Cannot open the X11 display\n");
        return 1;
    }
    root = DefaultRootWindow(display);
    if (check_only) {
        WindowBinding samples[] = {{11, 12}, {21, 21}};
        bindings = samples;
        binding_count = 2;
        assert(client_for_event(11) == 11);
        assert(client_for_event(12) == 11);
        assert(client_for_event(21) == 21);
        assert(client_for_event(99) == None);
        assert(XKeysymToKeycode(display, XK_Control_L) != 0);
        assert(is_double_click(11, 100, 10, 10, 11, 500, 18, 18));
        assert(!is_double_click(11, 100, 10, 10, 11, 501, 18, 18));
        assert(!is_double_click(11, 100, 10, 10, 12, 200, 10, 10));
        assert(!is_double_click(11, 100, 10, 10, 11, 200, 19, 10));
        assert(is_double_click(11, 0xfffffff0, 10, 10,
                               11, 0x10, 10, 10));
        puts("X11 display ready");
        XCloseDisplay(display);
        return 0;
    }

    XSetErrorHandler(ignore_x_error);
    net_active_window = XInternAtom(display, "_NET_ACTIVE_WINDOW", False);
    net_client_list = XInternAtom(display, "_NET_CLIENT_LIST", False);
    net_close_window = XInternAtom(display, "_NET_CLOSE_WINDOW", False);
    net_wm_state = XInternAtom(display, "_NET_WM_STATE", False);
    net_wm_state_maximized_horz =
        XInternAtom(display, "_NET_WM_STATE_MAXIMIZED_HORZ", False);
    net_wm_state_maximized_vert =
        XInternAtom(display, "_NET_WM_STATE_MAXIMIZED_VERT", False);
    net_wm_moveresize = XInternAtom(display, "_NET_WM_MOVERESIZE", False);
    gtk_show_window_menu = XInternAtom(display, "_GTK_SHOW_WINDOW_MENU", False);

    Atom owner_atom = XInternAtom(display, "_SUPER_MIDDLE_CLOSE_X11", False);
    Window owner = XCreateSimpleWindow(display, root, -1, -1, 1, 1, 0, 0, 0);
    if (XGetSelectionOwner(display, owner_atom) != None) {
        XCloseDisplay(display);
        return 0;
    }
    XSetSelectionOwner(display, owner_atom, owner, CurrentTime);
    XSelectInput(display, root, PropertyChangeMask);
    num_lock_mask = find_num_lock_mask();
    refresh_windows();

    for (;;) {
        XEvent event;
        XNextEvent(display, &event);
        if (event.type == ButtonPress)
            handle_button_press(&event.xbutton);
        else if (event.type == ButtonRelease)
            handle_button_release(&event.xbutton);
        else if (event.type == MotionNotify)
            handle_motion(&event.xmotion);
        else if (event.type == PropertyNotify &&
                 event.xproperty.atom == net_client_list)
            refresh_windows();
        else if (event.type == MappingNotify) {
            XRefreshKeyboardMapping(&event.xmapping);
            num_lock_mask = find_num_lock_mask();
            refresh_windows();
        } else if (event.type == SelectionClear)
            break;
    }

    XCloseDisplay(display);
    free(bindings);
    return 0;
}
