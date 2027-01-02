#!/usr/bin/env python3
"""Holds Ctrl+Alt+Shift+Escape for TurboLLM's screen runs and says when it is pressed.

A system-wide hotkey needs a passive key grab, which X11 only gives to a client of its own, so the daemon starts this
small client and reads one line from it:

    registered            the grab is held and the key will be reported
    pressed               the key was pressed; the client then exits
    unsupported: <why>    no display, no such key, or the combination is already taken

Nothing about the run is passed to it and nothing is written anywhere.
"""
import ctypes
import ctypes.util
import struct
import sys

MODIFIERS = 4 | 8 | 1  # ControlMask | Mod1Mask (Alt) | ShiftMask
CAPS_LOCK = 2  # LockMask
KEY = b"Escape"
EVENT_SIZE = 192
KEY_PRESS = 2


class ModifierMap(ctypes.Structure):
    _fields_ = [("keys_per_modifier", ctypes.c_int), ("keycodes", ctypes.POINTER(ctypes.c_ubyte))]


def num_lock_mask(x11, display):
    """The modifier NumLock is on this keyboard, usually Mod2, or 0 when it has none."""
    keycode = x11.XKeysymToKeycode(ctypes.c_void_p(display), x11.XStringToKeysym(b"Num_Lock"))
    if keycode == 0:
        return 0
    x11.XGetModifierMapping.restype = ctypes.POINTER(ModifierMap)
    x11.XGetModifierMapping.argtypes = [ctypes.c_void_p]
    x11.XFreeModifiermap.argtypes = [ctypes.POINTER(ModifierMap)]
    found = x11.XGetModifierMapping(ctypes.c_void_p(display))
    if not found:
        return 0
    per = found.contents.keys_per_modifier
    mask = 0
    for index in range(8 * per):
        if found.contents.keycodes[index] == keycode:
            mask |= 1 << (index // per)
    x11.XFreeModifiermap(found)
    return mask


def unsupported(why):
    print("unsupported: %s" % why, flush=True)
    sys.exit(3)


def main():
    name = ctypes.util.find_library("X11") or "libX11.so.6"
    try:
        x11 = ctypes.CDLL(name)
    except OSError:
        unsupported("the X11 library is not installed")
    x11.XOpenDisplay.restype = ctypes.c_void_p
    display = x11.XOpenDisplay(None)
    if not display:
        unsupported("no X11 display")
    x11.XDefaultRootWindow.restype = ctypes.c_ulong
    x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    root = x11.XDefaultRootWindow(ctypes.c_void_p(display))
    x11.XStringToKeysym.restype = ctypes.c_ulong
    x11.XStringToKeysym.argtypes = [ctypes.c_char_p]
    x11.XKeysymToKeycode.restype = ctypes.c_ubyte
    x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    keycode = x11.XKeysymToKeycode(ctypes.c_void_p(display), x11.XStringToKeysym(KEY))
    if keycode == 0:
        unsupported("the key has no keycode on this keyboard")

    failed = []
    handler_type = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)

    @handler_type
    def on_error(_display, _event):
        failed.append(True)
        return 0

    x11.XSetErrorHandler.argtypes = [handler_type]
    x11.XSetErrorHandler(on_error)
    x11.XGrabKey.argtypes = [
        ctypes.c_void_p, ctypes.c_int, ctypes.c_uint, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    ]
    # A grab matches the modifiers exactly, and a lock that is on counts as one.
    num_lock = num_lock_mask(x11, display)
    for locks in {0, CAPS_LOCK, num_lock, CAPS_LOCK | num_lock}:
        x11.XGrabKey(ctypes.c_void_p(display), keycode, MODIFIERS | locks, root, 1, 1, 1)
    x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x11.XSync(ctypes.c_void_p(display), 0)
    if failed:
        unsupported("another program already holds that combination")

    print("registered", flush=True)
    event = ctypes.create_string_buffer(EVENT_SIZE)
    x11.XNextEvent.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    while True:
        x11.XNextEvent(ctypes.c_void_p(display), ctypes.byref(event))
        if struct.unpack_from("<i", event, 0)[0] == KEY_PRESS:
            print("pressed", flush=True)
            return 0


if __name__ == "__main__":
    sys.exit(main())
