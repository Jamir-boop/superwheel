// SPDX-License-Identifier: GPL-2.0-or-later

#include <X11/Xlib.h>
#include <signal.h>
#include <stdio.h>

int main(void) {
    Display *display = XOpenDisplay(NULL);
    if (!display) {
        fputs("Superwheel: cannot open the X display\n", stderr);
        return 1;
    }

    Window root = DefaultRootWindow(display);
    const unsigned int modifiers[] = {
        Mod4Mask,
        Mod4Mask | LockMask,
        Mod4Mask | Mod2Mask,
        Mod4Mask | LockMask | Mod2Mask,
    };

    for (unsigned int i = 0; i < sizeof modifiers / sizeof modifiers[0]; i++) {
        XGrabButton(display, Button4, modifiers[i], root, False, ButtonPressMask,
            GrabModeAsync, GrabModeAsync, None, None);
        XGrabButton(display, Button5, modifiers[i], root, False, ButtonPressMask,
            GrabModeAsync, GrabModeAsync, None, None);
    }
    XSync(display, False);
    setvbuf(stdout, NULL, _IONBF, 0);
    signal(SIGPIPE, SIG_IGN);

    for (;;) {
        XEvent event;
        XNextEvent(display, &event);
        if (event.type == ButtonPress &&
            printf("%d\n", event.xbutton.button == Button4 ? 1 : -1) < 0)
            break;
    }

    XCloseDisplay(display);
    return 1;
}
