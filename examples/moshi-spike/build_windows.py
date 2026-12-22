"""Build the Windows probe against the v0.8.0-beta DLLs in an x64 MSVC developer prompt."""
import argparse
from pathlib import Path
import re
import subprocess
import tempfile

parser = argparse.ArgumentParser()
for arg in ("runtime", "moshi", "ggml", "sentencepiece"):
    parser.add_argument(arg, type=Path)
args = parser.parse_args()
runtime = args.runtime.resolve()
source = Path(__file__).with_name("probe.cpp").resolve()
includes = [args.moshi / "tools", args.moshi / "include", args.ggml / "include",
            args.sentencepiece / "src"]
includes = ["/I" + str(path.resolve()) for path in includes]
with tempfile.TemporaryDirectory() as temp:
    libs = []
    for name in ("ggml", "ggml-base", "moshi"):
        dll = runtime / (name + ".dll")
        exports = subprocess.check_output(["dumpbin", "/exports", dll], text=True)
        symbols = re.findall(r"^\s*\d+\s+[0-9A-F]+\s+[0-9A-F]+\s+(\S+)", exports, re.M)
        if not symbols:
            raise RuntimeError(f"No exports found in {dll}")
        definition = Path(temp, name + ".def")
        definition.write_text("LIBRARY " + dll.name + "\nEXPORTS\n" + "\n".join(symbols))
        lib = str(Path(temp, name + ".lib"))
        subprocess.run(["lib", "/nologo", "/machine:x64", "/def:" + str(definition),
                        "/out:" + lib], cwd=temp, check=True)
        libs.append(lib)
    subprocess.run(["cl", "/nologo", "/EHsc", "/MD", "/O2", "/std:c++20",
                    *includes, str(source), *libs, "/Fe:" + str(runtime / "moshi-probe.exe")],
                   cwd=temp, check=True)
