UUID := superwheel@jamir-boop.github.io
ZIP := $(UUID).shell-extension.zip
HELPER := superwheel-helper

.PHONY: check pack install clean

$(HELPER): helper.c
	$(CC) -O2 -Wall -Wextra -o $@ $< $$(pkg-config --cflags --libs x11)

check: $(HELPER)
	glib-compile-schemas --strict --dry-run schemas
	node --check extension.js
	node --check prefs.js

pack: check
	gnome-extensions pack --force --out-dir=. \
		--schema=schemas/org.gnome.shell.extensions.superwheel.gschema.xml \
		--extra-source=$(HELPER) .

install: pack
	gnome-extensions install --force $(ZIP)

clean:
	rm -f $(HELPER) $(ZIP)
