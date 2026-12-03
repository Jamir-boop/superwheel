// SPDX-License-Identifier: GPL-2.0-or-later

#include <X11/Xlib.h>
#include <assert.h>
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

static int x_fd, ready_fd, queued_events, grabs, poll_calls;
static bool interrupt_poll, notified;

static int test_poll(struct pollfd *fds, nfds_t count, int timeout) {
    assert(count == 2 && fds[0].fd == x_fd && fds[0].events == POLLIN);
    assert(fds[1].fd == STDOUT_FILENO && fds[1].events == 0);
    assert(timeout == (queued_events ? 0 : -1));
    assert(++poll_calls < 10);
    if (interrupt_poll) {
        interrupt_poll = false;
        errno = EINTR;
        return -1;
    }
    if (timeout == -1 && !notified) {
        assert(write(ready_fd, "R", 1) == 1);
        notified = true;
    }
    return poll(fds, count, timeout);
}

static void next_event(XEvent *event) {
    assert(queued_events > 0);
    event->type = ButtonPress;
    event->xbutton.button = queued_events-- == 2 ? Button4 : Button5;
}

static void close_display(void) {
    assert(grabs == 8);
    close(x_fd);
}

// Run the real helper loop with an idle pipe in place of the X connection.
#undef ConnectionNumber
#undef DefaultRootWindow
#define ConnectionNumber(...) x_fd
#define DefaultRootWindow(...) ((Window)1)
#define XOpenDisplay(...) ((Display *)1)
#define XGrabButton(display, button, modifiers, root, ...) ((void)(root), ++grabs)
#define XSync(...) ((void)0)
#define XPending(...) queued_events
#define XNextEvent(display, event) next_event(event)
#define XCloseDisplay(...) close_display()
#define poll test_poll
#define main helper_main
#include "../helper.c"
#undef main

static void check_reader_loss(int buffered_events, bool interrupted) {
    int output[2], transport[2], ready[2];
    assert(pipe(output) == 0 && pipe(transport) == 0 && pipe(ready) == 0);
    const pid_t child = fork();
    assert(child >= 0);
    if (child == 0) {
        close(output[0]);
        assert(dup2(output[1], STDOUT_FILENO) == STDOUT_FILENO);
        close(output[1]);
        close(ready[0]);
        x_fd = transport[0];
        ready_fd = ready[1];
        queued_events = buffered_events;
        interrupt_poll = interrupted;
        alarm(3);
        _exit(helper_main());
    }

    close(output[1]);
    close(transport[0]);
    close(transport[1]);
    close(ready[1]);
    char byte;
    assert(read(ready[0], &byte, 1) == 1 && byte == 'R');
    close(ready[0]);
    if (buffered_events) {
        char protocol[4];
        size_t length = 0;
        while (length < sizeof protocol) {
            const ssize_t count = read(output[0], protocol + length,
                sizeof protocol - length);
            assert(count > 0);
            length += count;
        }
        assert(protocol[0] == '1' && protocol[1] == '\n' &&
            protocol[2] == '-' && protocol[3] == '1');
        assert(read(output[0], &byte, 1) == 1 && byte == '\n');
    }
    close(output[0]);
    int status;
    assert(waitpid(child, &status, 0) == child);
    assert(WIFEXITED(status) && WEXITSTATUS(status) == 1);
}

int main(void) {
    check_reader_loss(0, false);
    check_reader_loss(0, true);
    check_reader_loss(2, true);
    puts("helper lifecycle checks passed");
    return 0;
}
