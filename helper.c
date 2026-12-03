// SPDX-License-Identifier: GPL-2.0-or-later

#include <X11/Xlib.h>
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <unistd.h>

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

    struct pollfd fds[] = {
        {.fd = ConnectionNumber(display), .events = POLLIN},
        {.fd = STDOUT_FILENO},
    };
    for (;;) {
        if (poll(fds, 2, XPending(display) ? 0 : -1) < 0) {
            if (errno == EINTR)
                continue;
            break;
        }
        if ((fds[0].revents | fds[1].revents) & (POLLERR | POLLHUP | POLLNVAL))
            break;
        if (!XPending(display))
            continue;

        XEvent event;
        XNextEvent(display, &event);
        if (event.type == ButtonPress &&
            printf("%d\n", event.xbutton.button == Button4 ? 1 : -1) < 0)
            break;
    }

    XCloseDisplay(display);
    return 1;
}
