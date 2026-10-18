"""Native folder picker subprocess. Prints the chosen path on stdout, or nothing if cancelled."""
from __future__ import annotations

import ctypes
import os
import sys
import uuid
from ctypes import POINTER, WINFUNCTYPE, byref, c_long, c_uint, c_ulong, c_ushort, c_void_p, c_wchar_p
from pathlib import Path


def pick_folder_tk(initial: str | None) -> str | None:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    initialdir = initial if initial and os.path.isdir(initial) else os.path.expanduser("~")
    path = filedialog.askdirectory(initialdir=initialdir, mustexist=True, title="Browse for video")
    root.destroy()
    return path or None


class GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", c_ulong),
        ("Data2", c_ushort),
        ("Data3", c_ushort),
        ("Data4", ctypes.c_ubyte * 8),
    ]


def _guid(value: str) -> GUID:
    return GUID.from_buffer_copy(uuid.UUID(value).bytes_le)


def _call(obj, index, restype, argtypes, *args):
    table = ctypes.cast(obj, POINTER(c_void_p))
    address = ctypes.cast(table[0], POINTER(c_void_p))[index]
    function = WINFUNCTYPE(restype, c_void_p, *argtypes)(address)
    return function(obj, *args)


def _release(obj) -> None:
    if obj:
        _call(obj, 2, c_ulong, ())


def _check(result: int, action: str) -> None:
    if result < 0:
        raise OSError(f"{action} failed ({result & 0xFFFFFFFF:08X})")


def pick_folder_windows(initial: str | None) -> str | None:
    ole32 = ctypes.windll.ole32
    shell32 = ctypes.windll.shell32
    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    ole32.CoInitializeEx.argtypes = [c_void_p, c_ulong]
    ole32.CoInitializeEx.restype = c_long
    ole32.CoUninitialize.argtypes = []
    ole32.CoCreateInstance.argtypes = [POINTER(GUID), c_void_p, c_ulong, POINTER(GUID), POINTER(c_void_p)]
    ole32.CoCreateInstance.restype = c_long
    ole32.CoTaskMemFree.argtypes = [c_void_p]
    shell32.SHCreateItemFromParsingName.argtypes = [c_wchar_p, c_void_p, POINTER(GUID), POINTER(c_void_p)]
    shell32.SHCreateItemFromParsingName.restype = c_long
    user32.GetForegroundWindow.restype = c_void_p
    user32.GetWindowThreadProcessId.argtypes = [c_void_p, POINTER(c_ulong)]
    user32.GetWindowThreadProcessId.restype = c_ulong
    user32.AttachThreadInput.argtypes = [c_ulong, c_ulong, ctypes.c_int]
    user32.AttachThreadInput.restype = ctypes.c_int
    user32.SetForegroundWindow.argtypes = [c_void_p]
    kernel32.GetCurrentThreadId.restype = c_ulong

    cls_dialog = _guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")
    iid_dialog = _guid("d57c7288-d4ad-4768-be02-9d969532d960")
    iid_shell = _guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")
    pick_folders = 0x20
    force_filesystem = 0x40
    path_must_exist = 0x800
    filesystem_path = 0x80058000
    cancelled = 0x800704C7

    started = ole32.CoInitializeEx(None, 2)
    if started < 0 and (started & 0xFFFFFFFF) != 0x80010106:
        _check(started, "Start COM")
    dialog = c_void_p()
    folder = c_void_p()
    item = c_void_p()
    attached = 0
    current_thread = 0
    try:
        _check(ole32.CoCreateInstance(byref(cls_dialog), None, 1, byref(iid_dialog), byref(dialog)), "Open folder dialog")
        options = c_uint()
        _check(_call(dialog, 10, c_long, (POINTER(c_uint),), byref(options)), "Read dialog options")
        options.value |= pick_folders | force_filesystem | path_must_exist
        _check(_call(dialog, 9, c_long, (c_uint,), options.value), "Set folder mode")
        _check(_call(dialog, 17, c_long, (c_wchar_p,), "Browse for video"), "Set dialog title")
        if initial and os.path.isdir(initial):
            if shell32.SHCreateItemFromParsingName(initial, None, byref(iid_shell), byref(folder)) >= 0:
                _call(dialog, 12, c_long, (c_void_p,), folder)
        owner = user32.GetForegroundWindow()
        if owner:
            current_thread = kernel32.GetCurrentThreadId()
            foreground_thread = user32.GetWindowThreadProcessId(owner, None)
            attached = user32.AttachThreadInput(current_thread, foreground_thread, True)
            user32.SetForegroundWindow(owner)
        shown = _call(dialog, 3, c_long, (c_void_p,), owner or None)
        if (shown & 0xFFFFFFFF) == cancelled:
            return None
        _check(shown, "Show folder dialog")
        _check(_call(dialog, 20, c_long, (POINTER(c_void_p),), byref(item)), "Read selected folder")
        name = c_wchar_p()
        _check(_call(item, 5, c_long, (c_uint, POINTER(c_wchar_p)), filesystem_path, byref(name)), "Read folder path")
        try:
            return name.value or None
        finally:
            if name:
                ole32.CoTaskMemFree(name)
    finally:
        _release(item)
        _release(folder)
        _release(dialog)
        if attached and current_thread:
            user32.AttachThreadInput(current_thread, user32.GetWindowThreadProcessId(owner, None), False)
        if started >= 0:
            ole32.CoUninitialize()


def emit_path(path: str) -> None:
    sys.stdout.buffer.write((path + "\n").encode("utf-8"))
    sys.stdout.buffer.flush()


def main() -> int:
    initial = sys.argv[1].strip() if len(sys.argv) > 1 else ""
    path = pick_folder_windows(initial or None) if sys.platform == "win32" else pick_folder_tk(initial or None)
    if path:
        emit_path(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
