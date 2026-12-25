"""A virtual mouse, so the system draws the cursor. The helper writes its movement straight to the device."""

import fcntl
import os
import struct

EV_KEY, EV_REL = 1, 2
REL_X, REL_Y, REL_WHEEL, REL_WHEEL_HI_RES = 0, 1, 8, 11
BTN_LEFT, BTN_RIGHT, BTN_MIDDLE = 0x110, 0x111, 0x112
UI_DEV_CREATE, UI_DEV_DESTROY = 0x5501, 0x5502
UI_DEV_SETUP = 0x405C5503
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_RELBIT = 0x40045564, 0x40045565, 0x40045566
BUS_VIRTUAL = 6


class Mouse:
    def __init__(self):
        self.connected = False
        self.file = None
        self.problem = ""
        try:
            self.file = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
        except OSError as error:
            self.problem = error.strerror or str(error)

    def connect(self):
        """Raises OSError if this system does not allow it."""
        if self.file is None:
            raise OSError(self.problem)
        if self.connected:
            return
        for kind in (EV_KEY, EV_REL):
            fcntl.ioctl(self.file, UI_SET_EVBIT, kind)
        for button in (BTN_LEFT, BTN_RIGHT, BTN_MIDDLE):
            fcntl.ioctl(self.file, UI_SET_KEYBIT, button)
        for axis in (REL_X, REL_Y, REL_WHEEL, REL_WHEEL_HI_RES):
            fcntl.ioctl(self.file, UI_SET_RELBIT, axis)
        fcntl.ioctl(self.file, UI_DEV_SETUP, struct.pack("HHHH80sI", BUS_VIRTUAL, 0x4E42, 1, 1, b"Native Browser pointer", 0))
        fcntl.ioctl(self.file, UI_DEV_CREATE)
        self.connected = True

    def disconnect(self):
        """Unplugs the mouse. Linux releases any button still held."""
        if not self.connected:
            return
        self.connected = False
        try:
            fcntl.ioctl(self.file, UI_DEV_DESTROY)
        except OSError:
            pass

    def close(self):
        self.disconnect()
        if self.file is not None:
            os.close(self.file)
            self.file = None
