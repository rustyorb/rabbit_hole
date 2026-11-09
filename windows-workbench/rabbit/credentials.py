import base64
import ctypes
import json
import os
import threading
from ctypes import wintypes
from pathlib import Path


class Blob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]


class Credentials:
    """Windows account-bound storage; credentials never enter research records."""

    def __init__(self, root):
        self.path = Path(root) / "credentials.dpapi.json"
        self.lock = threading.Lock()

    def _read(self):
        return json.loads(self.path.read_text()) if self.path.exists() else {}

    def has(self, provider):
        return provider in self._read()

    @staticmethod
    def _crypt(raw, decrypt=False):
        if os.name != "nt":
            raise ValueError("On this operating system, use a server environment variable for credentials.")
        buffer = ctypes.create_string_buffer(raw)
        source = Blob(len(raw), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))
        output = Blob()
        api = ctypes.windll.crypt32.CryptUnprotectData if decrypt else ctypes.windll.crypt32.CryptProtectData
        success = api(ctypes.byref(source), None, None, None, None, 0, ctypes.byref(output))
        if not success:
            raise ValueError("The credential could not be opened with this Windows account.")
        try:
            return ctypes.string_at(output.data, output.size)
        finally:
            ctypes.windll.kernel32.LocalFree(ctypes.cast(output.data, ctypes.c_void_p))

    def save(self, provider, value):
        encrypted = base64.b64encode(self._crypt(value.encode())).decode()
        with self.lock:
            values = self._read()
            values[provider] = encrypted
            temp = self.path.with_suffix(".tmp")
            temp.write_text(json.dumps(values), encoding="utf-8")
            temp.replace(self.path)

    def get(self, provider):
        encrypted = self._read().get(provider)
        return self._crypt(base64.b64decode(encrypted), True).decode() if encrypted else ""
