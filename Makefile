UUID := superwheel@jamir-boop.github.io
ZIP := $(UUID).shell-extension.zip
HELPER := superwheel-helper
WINDOW_HELPER := superwheel-window-helper
WINDOW_AUTOSTART := superwheel-window-helper.desktop

.PHONY: check check-wayland check-window-actions configure-window-actions pack install install-window-actions install-all clean

$(HELPER): helper.c
	$(CC) -O2 -Wall -Wextra -o $@ $< $$(pkg-config --cflags --libs x11)

$(WINDOW_HELPER): window-helper.c
	$(CC) -O2 -Wall -Wextra -o $@ $< \
		$$(pkg-config --cflags --libs x11) -l:libXtst.so.6

check: $(HELPER)
	glib-compile-schemas --strict --dry-run schemas
	node --check extension.js
	node --check prefs.js
	node tests/media-lifecycle.cjs
	node tests/window-menu.cjs
	node tests/wayland-logic.cjs
	@task_test=$$(mktemp); trap 'rm -f "$$task_test"' EXIT; \
		$(CC) -O2 -Wall -Wextra -o "$$task_test" tests/helper-lifecycle.c && "$$task_test"

check-wayland:
	sh tests/wayland-session.sh

check-window-actions: $(WINDOW_HELPER)
	./$(WINDOW_HELPER) --check

configure-window-actions:
	gsettings set org.gnome.desktop.wm.preferences mouse-button-modifier disabled
	gsettings set org.gnome.desktop.wm.preferences resize-with-right-button false

pack: check
	gnome-extensions pack --force --out-dir=. \
		--schema=schemas/org.gnome.shell.extensions.superwheel.gschema.xml \
		--extra-source=$(HELPER) .

install: pack
	gnome-extensions install --force $(ZIP)

install-window-actions: $(WINDOW_HELPER) configure-window-actions
	install -Dm755 $(WINDOW_HELPER) $(HOME)/.local/bin/$(WINDOW_HELPER)
	install -Dm644 $(WINDOW_AUTOSTART) \
		$(HOME)/.config/autostart/$(WINDOW_AUTOSTART)

install-all: install install-window-actions

clean:
	rm -f $(HELPER) $(WINDOW_HELPER) $(ZIP)
