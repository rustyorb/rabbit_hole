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

    def _entry(self, provider):
        value = self._read().get(provider)
        return {"secret": value, "base_url": None} if isinstance(value, str) else value  # older files hold the secret alone

    def address(self, provider):
        """The server address this provider's key was saved for; None when the file predates that record."""
        entry = self._entry(provider)
        return entry["base_url"] if entry else None

    def _write(self, values):
        temp = self.path.with_suffix(".tmp")
        temp.write_text(json.dumps(values), encoding="utf-8")
        temp.replace(self.path)

    def bind(self, provider, base_url):
        """Gives a key saved before addresses were recorded the address it has been used with."""
        with self.lock:
            values = self._read()
            if isinstance(values.get(provider), str):
                values[provider] = {"secret": values[provider], "base_url": base_url.rstrip("/")}
                self._write(values)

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

    def save(self, provider, value, base_url=""):
        encrypted = base64.b64encode(self._crypt(value.encode())).decode()
        with self.lock:
            values = self._read()
            values[provider] = {"secret": encrypted, "base_url": base_url.rstrip("/")}
            self._write(values)

    def get(self, provider, base_url=None):
        """The key, or nothing when it was saved for a different server address than the one asking."""
        entry = self._entry(provider)
        if not entry or (base_url is not None and entry["base_url"] is not None and entry["base_url"] != base_url.rstrip("/")):
            return ""
        return self._crypt(base64.b64decode(entry["secret"]), True).decode()
