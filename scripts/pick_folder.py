"""Native folder picker subprocess. Prints the chosen path on stdout, or nothing if cancelled."""
from __future__ import annotations

import ctypes
import os
import subprocess
import sys
import uuid
from ctypes import POINTER, byref, c_long, c_uint, c_ulong, c_ushort, c_void_p, c_wchar_p
from pathlib import Path

if sys.platform == "win32":
    from ctypes import WINFUNCTYPE


def _blocked(path: str) -> bool:
    root = Path(__file__).resolve().parents[1]
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    from asl_review.folder_picker import path_in_deleted_files

    return path_in_deleted_files(path)


def _shell_item_text(item, sigdn: int) -> str:
    name = c_wchar_p()
    ole32 = ctypes.windll.ole32
    ole32.CoTaskMemFree.argtypes = [c_void_p]
    result = _call(item, 5, c_long, (c_uint, POINTER(c_wchar_p)), sigdn, byref(name))
    if result < 0 or not name:
        return ""
    try:
        return name.value or ""
    finally:
        ole32.CoTaskMemFree(name)


def _item_in_deleted_files(item, folder: bool) -> bool:
    if folder:
        display = _shell_item_text(item, 0)
        if display.casefold() == "deleted files":
            return True
    path = _shell_item_text(item, 0x80058000)
    return bool(path) and _blocked(path)


class _FilterSpec(ctypes.Structure):
    _fields_ = [("name", c_wchar_p), ("spec", c_wchar_p)]


class _ComObject(ctypes.Structure):
    _fields_ = [("vtable", c_void_p)]


class FileDialogEvents:
    """Blocks navigation into a folder named deleted files."""

    def __init__(self):
        self.refs = 1
        denied = c_long(0x80070005).value
        missing = c_long(0x80004002).value
        unknown = _guid("00000000-0000-0000-C000-000000000046")
        events = _guid("973510DB-7D7F-452B-8975-74A85828D354")

        def query_interface(this, iid, out):
            try:
                if _guid_equal(iid.contents, unknown) or _guid_equal(iid.contents, events):
                    self.refs += 1
                    out[0] = this
                    return 0
            except Exception:
                pass
            out[0] = None
            return missing

        def add_ref(this):
            self.refs += 1
            return self.refs

        def release(this):
            self.refs = max(0, self.refs - 1)
            return self.refs

        def on_file_ok(this, dialog):
            try:
                item = c_void_p()
                if _call(dialog, 20, c_long, (POINTER(c_void_p),), byref(item)) < 0:
                    return 0
                try:
                    if _item_in_deleted_files(item, False):
                        return denied
                finally:
                    _release(item)
            except Exception:
                return 0
            return 0

        def on_folder_changing(this, dialog, item):
            try:
                if item and _item_in_deleted_files(item, True):
                    return denied
            except Exception:
                return 0
            return 0

        def allow(*_args):
            return 0

        query = WINFUNCTYPE(c_long, c_void_p, POINTER(GUID), POINTER(c_void_p))
        count = WINFUNCTYPE(c_ulong, c_void_p)
        file_ok = WINFUNCTYPE(c_long, c_void_p, c_void_p)
        folder_changing = WINFUNCTYPE(c_long, c_void_p, c_void_p, c_void_p)
        simple = WINFUNCTYPE(c_long, c_void_p, c_void_p)
        respond = WINFUNCTYPE(c_long, c_void_p, c_void_p, c_void_p, POINTER(c_uint))
        self._callbacks = [
            query(query_interface),
            count(add_ref),
            count(release),
            file_ok(on_file_ok),
            folder_changing(on_folder_changing),
            simple(allow),
            simple(allow),
            respond(allow),
            simple(allow),
            respond(allow),
        ]
        vtable = (c_void_p * len(self._callbacks))(*[ctypes.cast(callback, c_void_p) for callback in self._callbacks])
        self._vtable = vtable
        self._object = _ComObject(ctypes.cast(vtable, c_void_p))
        self.pointer = ctypes.addressof(self._object)


def _guid_equal(left: GUID, right: GUID) -> bool:
    return ctypes.string_at(ctypes.addressof(left), 16) == ctypes.string_at(ctypes.addressof(right), 16)


def pick_macos(initial: str | None, choose_file: bool = False) -> str | None:
    initialdir = initial if initial and os.path.isdir(initial) and not (choose_file and _blocked(initial)) else os.path.expanduser("~")
    script = '''on run argv
    set initialFolder to POSIX file (item 1 of argv) as alias
    try
        activate
        if item 2 of argv is "file" then
            set selectedItem to choose file with prompt "Import clip" default location initialFolder of type {"mp4", "mov", "webm", "m4v", "mkv", "avi"}
        else
            set selectedItem to choose folder with prompt "Browse for video" default location initialFolder
        end if
        return POSIX path of selectedItem
    on error number -128
        return ""
    end try
end run'''
    result = subprocess.run(
        ["/usr/bin/osascript", "-", initialdir, "file" if choose_file else "folder"],
        input=script, capture_output=True, text=True, encoding="utf-8", timeout=3600,
    )
    if result.returncode:
        raise ValueError((result.stderr or "The macOS file picker could not open.").strip())
    path = result.stdout.strip()
    if path and choose_file and _blocked(path):
        raise ValueError("Deleted files cannot be added to the teacher response library.")
    return path or None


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


def pick_file_tk(initial: str | None) -> str | None:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    initialdir = initial if initial and os.path.isdir(initial) and not _blocked(initial) else os.path.expanduser("~")
    path = filedialog.askopenfilename(
        initialdir=initialdir,
        title="Import clip",
        filetypes=[("Videos", "*.mp4 *.mov *.webm *.m4v *.mkv *.avi")],
    )
    root.destroy()
    if path and _blocked(path):
        raise ValueError("Deleted files cannot be added to the teacher response library.")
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


def pick_folder_windows(initial: str | None, choose_file: bool = False) -> str | None:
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
    file_must_exist = 0x1000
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
    events = None
    cookie = c_ulong()
    try:
        _check(ole32.CoCreateInstance(byref(cls_dialog), None, 1, byref(iid_dialog), byref(dialog)), "Open folder dialog")
        options = c_uint()
        _check(_call(dialog, 10, c_long, (POINTER(c_uint),), byref(options)), "Read dialog options")
        if choose_file:
            options.value = (options.value & ~pick_folders) | force_filesystem | path_must_exist | file_must_exist
        else:
            options.value |= pick_folders | force_filesystem | path_must_exist
        _check(_call(dialog, 9, c_long, (c_uint,), options.value), "Set folder mode")
        title = "Import clip" if choose_file else "Browse for video"
        _check(_call(dialog, 17, c_long, (c_wchar_p,), title), "Set dialog title")
        if choose_file:
            spec = _FilterSpec("Videos", "*.mp4;*.mov;*.webm;*.m4v;*.mkv;*.avi")
            _check(_call(dialog, 4, c_long, (c_uint, POINTER(_FilterSpec)), 1, byref(spec)), "Set file types")
            _call(dialog, 5, c_long, (c_uint,), 1)
            events = FileDialogEvents()
            _check(_call(dialog, 7, c_long, (c_void_p, POINTER(c_ulong)), events.pointer, byref(cookie)), "Watch the file dialog")
        if initial and os.path.isdir(initial) and not (choose_file and _blocked(initial)):
            if shell32.SHCreateItemFromParsingName(initial, None, byref(iid_shell), byref(folder)) >= 0:
                _call(dialog, 12, c_long, (c_void_p,), folder)
        if os.environ.get("ASL_TEST_SKIP_DIALOG") == "1":
            return None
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
        if dialog and cookie.value:
            _call(dialog, 8, c_long, (c_ulong,), cookie.value)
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
    args = [arg for arg in sys.argv[1:] if arg != "--file"]
    choose_file = "--file" in sys.argv[1:]
    initial = args[0].strip() if args else ""
    try:
        if sys.platform == "darwin":
            path = pick_macos(initial or None, choose_file)
        elif choose_file:
            path = pick_folder_windows(initial or None, True) if sys.platform == "win32" else pick_file_tk(initial or None)
        else:
            path = pick_folder_windows(initial or None) if sys.platform == "win32" else pick_folder_tk(initial or None)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    if path and choose_file and _blocked(path):
        print("Deleted files cannot be added to the teacher response library.", file=sys.stderr)
        return 1
    if path:
        emit_path(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
