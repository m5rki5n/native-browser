"""Unpacks an archive with the system's libarchive, which reads far more kinds than Python: rar, 7z, zst and others.

Runs as a program of its own with the system's Python, so that a broken archive cannot take the plugin down.
Usage: unpack.py folder file [more parts of the same archive]. Exit code 3 means that the system has no libarchive.
Writes how many bytes of the archive it has read, one number per line.
"""

import ctypes
import ctypes.util
import locale
import os
import sys
import time

EOF, OK, WARN = 1, 0, -20
FILE, FOLDER, LINK, KINDS = 0o100000, 0o040000, 0o120000, 0o170000
# Keep times. Refuse to go through links, up a folder, or to another place altogether.
FLAGS = 0x0004 | 0x0100 | 0x0200 | 0x10000


def load():
    for name in ("libarchive.so.13", ctypes.util.find_library("archive")):
        try:
            if name:
                return ctypes.CDLL(name)
        except OSError:
            pass
    return None


def stays_inside(path, link=None):
    if link is not None:
        if link.startswith(b"/"):
            return False
        path = os.path.join(os.path.dirname(path), link)
    path = os.path.normpath(path)
    return not path.startswith(b"/") and path.split(b"/")[0] != b".."


def unpack(folder, parts):
    lib = load()
    if not lib:
        return 3
    pointer, text, number = ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int
    for name, result, arguments in (
            ("archive_read_new", pointer, []), ("archive_write_disk_new", pointer, []), ("archive_error_string", text, [pointer]),
            ("archive_read_support_filter_all", number, [pointer]), ("archive_read_support_format_all", number, [pointer]),
            ("archive_read_open_filenames", number, [pointer, ctypes.POINTER(text), ctypes.c_size_t]),
            ("archive_filter_bytes", ctypes.c_int64, [pointer, number]), ("archive_read_next_header", number, [pointer, ctypes.POINTER(pointer)]), ("archive_read_has_encrypted_entries", number, [pointer]),
            ("archive_entry_pathname", text, [pointer]), ("archive_entry_symlink", text, [pointer]), ("archive_entry_hardlink", text, [pointer]),
            ("archive_entry_filetype", ctypes.c_uint, [pointer]), ("archive_entry_is_encrypted", number, [pointer]),
            ("archive_entry_set_perm", None, [pointer, ctypes.c_uint]), ("archive_entry_perm", ctypes.c_uint, [pointer]),
            ("archive_write_disk_set_options", number, [pointer, number]), ("archive_write_header", number, [pointer, pointer]),
            ("archive_read_data_block", number, [pointer, ctypes.POINTER(pointer), ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_int64)]),
            ("archive_write_data_block", ctypes.c_ssize_t, [pointer, pointer, ctypes.c_size_t, ctypes.c_int64]),
            ("archive_write_finish_entry", number, [pointer]), ("archive_write_close", number, [pointer])):
        function = getattr(lib, name)
        function.restype, function.argtypes = result, arguments
    source, disk, entry = lib.archive_read_new(), lib.archive_write_disk_new(), pointer()
    lib.archive_read_support_filter_all(source)
    lib.archive_read_support_format_all(source)
    lib.archive_write_disk_set_options(disk, FLAGS)

    def stop(archive):
        if lib.archive_read_has_encrypted_entries(source) > 0:
            raise RuntimeError("It has a password, and the browser cannot unpack those")
        raise RuntimeError((lib.archive_error_string(archive) or b"The archive is damaged").decode(errors="replace"))

    names = (text * (len(parts) + 1))(*[os.fsencode(os.path.abspath(part)) for part in parts], None)
    os.chdir(folder)
    if lib.archive_read_open_filenames(source, names, 1 << 20) != OK:
        stop(source)
    done, told = 0, 0.0
    block, size, offset = pointer(), ctypes.c_size_t(), ctypes.c_int64()
    while (state := lib.archive_read_next_header(source, ctypes.byref(entry))) != EOF:
        if state < WARN:
            stop(source)
        if lib.archive_entry_is_encrypted(entry) > 0:
            raise RuntimeError("It has a password, and the browser cannot unpack those")
        path, kind, hard = lib.archive_entry_pathname(entry), lib.archive_entry_filetype(entry) & KINDS, lib.archive_entry_hardlink(entry)
        if path is None or not stays_inside(path):
            raise RuntimeError("It wants to write outside its own folder")
        # Links that lead elsewhere, devices and the like have no place in a download
        if hard is not None:
            if not stays_inside(hard):
                continue
        elif kind == LINK:
            if not stays_inside(path, lib.archive_entry_symlink(entry) or b"/"):
                continue
        elif kind not in (FILE, FOLDER):
            continue
        if hard is None and kind != LINK:
            keep = lib.archive_entry_perm(entry) & 0o111 if kind == FILE else 0o755
            lib.archive_entry_set_perm(entry, keep | (0o644 if kind == FILE else 0))
        if lib.archive_write_header(disk, entry) < WARN:
            stop(disk)
        while hard is None and kind == FILE and (state := lib.archive_read_data_block(source, ctypes.byref(block), ctypes.byref(size), ctypes.byref(offset))) != EOF:
            if state < WARN:
                stop(source)
            if time.monotonic() - told > 0.25:
                told = time.monotonic()
                print(lib.archive_filter_bytes(source, -1), flush=True)
            if lib.archive_write_data_block(disk, block, size, offset) < 0:
                stop(disk)
        if lib.archive_write_finish_entry(disk) < WARN:
            stop(disk)
        done += 1
    if lib.archive_write_close(disk) < WARN:
        stop(disk)
    if not done:
        raise RuntimeError("There is nothing in it")
    return 0


if __name__ == "__main__":
    try:
        locale.setlocale(locale.LC_ALL, "")
    except locale.Error:
        pass
    try:
        sys.exit(unpack(sys.argv[1], sys.argv[2:]))
    except RuntimeError as problem:
        print(problem, file=sys.stderr)
        sys.exit(1)
