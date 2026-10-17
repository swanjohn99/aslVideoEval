"""Native folder picker subprocess. Prints the chosen path on stdout, or nothing if cancelled."""
from __future__ import annotations

import os
import sys


def pick_folder_tk(initial: str | None) -> str | None:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    initialdir = initial if initial and os.path.isdir(initial) else os.path.expanduser("~")
    path = filedialog.askdirectory(initialdir=initialdir, mustexist=True, title="Select a folder")
    root.destroy()
    return path or None


def pick_folder_windows(initial: str | None) -> str | None:
    import ctypes
    from ctypes import Structure, byref, c_int, c_void_p, create_unicode_buffer, windll, wintypes

    BIF_RETURNONLYFSDIRS = 0x00000001
    BIF_USENEWUI = 0x00000050

    class BROWSEINFO(Structure):
        _fields_ = [
            ("hwndOwner", wintypes.HWND),
            ("pidlRoot", c_void_p),
            ("pszDisplayName", wintypes.LPWSTR),
            ("lpszTitle", wintypes.LPCWSTR),
            ("ulFlags", c_int),
            ("lpfn", c_void_p),
            ("lParam", ctypes.c_longlong),
            ("iImage", c_int),
        ]

    buffer = create_unicode_buffer(260)
    info = BROWSEINFO()
    info.pszDisplayName = buffer
    info.lpszTitle = "Select a folder"
    info.ulFlags = BIF_RETURNONLYFSDIRS | BIF_USENEWUI
    if initial and os.path.isdir(initial):
        info.lParam = ctypes.c_longlong(ctypes.cast(ctypes.c_wchar_p(initial), c_void_p).value or 0)

    pidl = windll.shell32.SHBrowseForFolderW(byref(info))
    if not pidl:
        return None
    path_buffer = create_unicode_buffer(260)
    try:
        if not windll.shell32.SHGetPathFromIDListW(pidl, path_buffer):
            return None
        return path_buffer.value or None
    finally:
        windll.ole32.CoTaskMemFree(pidl)


def main() -> int:
    initial = sys.argv[1] if len(sys.argv) > 1 else ""
    initial = initial.strip() or None
    if sys.platform == "win32":
        path = pick_folder_windows(initial)
    else:
        path = pick_folder_tk(initial)
    if path:
        print(path, flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
