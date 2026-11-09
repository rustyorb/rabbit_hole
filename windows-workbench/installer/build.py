"""Build the self-contained x64 Windows installer without installing build tools."""

import argparse
import hashlib
import importlib.metadata
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = "python-3.14.10-embed-amd64.zip"
RUNTIME_URL = f"https://www.python.org/ftp/python/3.14.10/{RUNTIME}"
RUNTIME_SHA256 = "90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159"


def bundle_pdf_support(destination):
    try:
        distribution = importlib.metadata.distribution("pypdf")
    except importlib.metadata.PackageNotFoundError:
        print("pypdf is absent. This installer preserves PDFs but cannot extract their text.")
        return
    for entry in distribution.files or []:
        if "__pycache__" in entry.parts:
            continue
        if entry.parts[0] == "pypdf" or ("licenses" in entry.parts and entry.parts[0].endswith(".dist-info")):
            target = destination / entry
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(distribution.locate_file(entry), target)
    print(f"Included pypdf {distribution.version} and its license.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--makensis", default=shutil.which("makensis"))
    parser.add_argument("--runtime-zip", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "dist" / "RabbitHole-Setup-x64.exe")
    args = parser.parse_args()
    if not args.makensis:
        parser.error("Pass --makensis with the path to the NSIS compiler.")
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rabbit-build-", dir=output.parent) as temp:
        stage = Path(temp)
        payload = stage / "payload"
        app = payload / "app"
        runtime = app / "runtime"
        runtime.mkdir(parents=True)
        source = args.runtime_zip
        if source is None:
            source = stage / RUNTIME
            with urllib.request.urlopen(RUNTIME_URL, timeout=60) as response, source.open("wb") as target:
                shutil.copyfileobj(response, target)
        if hashlib.sha256(source.read_bytes()).hexdigest() != RUNTIME_SHA256:
            raise ValueError("The embedded Python ZIP did not match the published SHA-256.")
        with zipfile.ZipFile(source) as archive:
            archive.extractall(runtime)
        (runtime / "python314._pth").write_text("python314.zip\n.\n..\n", encoding="ascii")
        shutil.copyfile(ROOT / "app.py", app / "app.py")
        for folder in ("rabbit", "web"):
            shutil.copytree(ROOT / folder, app / folder, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        bundle_pdf_support(app)
        icon = (ROOT / "web/assets/rabbit-hole-bunny.png").read_bytes()
        (payload / "RabbitHole.ico").write_bytes(struct.pack("<HHHBBBBHHII", 0, 1, 1, 0, 0, 0, 0, 1, 32, len(icon), 22) + icon)
        subprocess.run([str(compiler), "/nologo", "/target:winexe", "/platform:x64", "/optimize+",
                        "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll",
                        f"/win32icon:{payload / 'RabbitHole.ico'}", f"/out:{payload / 'RabbitHole.exe'}",
                        str(ROOT / "installer/Launcher.cs")], check=True)
        subprocess.run([str(Path(args.makensis).resolve()), f"/DPAYLOAD={payload}", f"/DSETUP_EXE={output}",
                        str(ROOT / "installer/RabbitHole.nsi")], check=True)
    print(f"{output}\nSHA-256 {hashlib.sha256(output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
