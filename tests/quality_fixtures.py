"""A stand-in for quality that the pc-security and pc-tidy tests put on PATH."""

FAKE_KEY = "AK" + "IAQYLPMTYX3QZ5ABCD"  # assembled so this repository's own secret scan stays green

# A stand-in for quality that follows the handed-files contract: it reads the names on stdin, judges each file by
# content, prints rows by position and logs what it was handed. FAKE_MODE makes it hostile or old.
FAKE_QUALITY_BODY = '''
import json, os, re, signal, sys, time
arguments = sys.argv[1:]
mode = os.environ.get("FAKE_MODE", "")
if os.environ.get("GITHUB_ACTIONS") == "true":
    print("::stop-commands::" + "0" * 32)
if arguments == ["--version"]:
    print("quality " + os.environ.get("FAKE_VERSION", "0.30.0") + " · this repository's gate pins v0.30.0")
    sys.exit(0)
if arguments != ["secrets", "--files0-from", "-"] or mode == "old":
    sys.stderr.write("error: unknown command\\n")
    sys.exit(2)
names = [os.fsdecode(name) for name in sys.stdin.buffer.read().split(b"\\0")[:-1]]
tmpdir = os.environ.get("TMPDIR")
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(json.dumps({"names": names, "tmpdir": tmpdir, "cwd": os.getcwd(),
                          "scratch": sorted(os.listdir(tmpdir)) if tmpdir else None}) + "\\n")
if not names:
    print("✓ clean · 0 files · <1s")
    sys.exit(0)
if mode == "hang":
    time.sleep(30)
if mode == "interrupt":
    os.kill(os.getppid(), signal.SIGINT)
    time.sleep(30)
hits, gone, contents = [], [], []
for position, name in enumerate(names, 1):
    if name.endswith("vanishing.txt"):
        gone.append(position)
        continue
    text = open(name, "rb").read().decode("utf-8", "replace")
    contents.append(text)
    for number, line in enumerate(text.splitlines(), 1):
        if re.search("AK" + "IA[A-Z0-9]{16}", line):
            hits.append((position, number, "aws-access-token"))
        elif re.search("BEGIN [A-Z ]*PRIVATE KEY", line):
            hits.append((position, number, "private-key"))
echo = "".join(contents)
closing = "✓ clean · %d files · <1s" % len(names)
row = "  ! 1:1  secret         gitleaks rule aws-access-token · value not shown"
if mode == "garbage":
    print("surprise " + echo)
    sys.exit(0)
if mode == "invalid-utf8":
    sys.stdout.buffer.write(b"\\xff\\xfe" + echo.encode())
    sys.exit(0)
if mode in ("exit-three", "interrupted", "empty-failure"):
    sys.stderr.write(echo)
    print(closing if mode == "exit-three" else "", end="")
    sys.exit({"exit-three": 3, "interrupted": 130, "empty-failure": 2}[mode])
if mode == "silent-clean":
    sys.stderr.write(echo)
    sys.exit(0)
if mode == "clean-with-row":
    print(row + "\\n" + closing + echo)
    sys.exit(0)
if mode == "finding-without-closing":
    print(row)
    sys.exit(1)
if mode == "miscount-clean":
    print("✓ clean · %d files · <1s" % (len(names) + 1))
    sys.exit(0)
if mode == "miscount-findings":
    print(row + "\\n! 1 finding in 1 file · %d files clean · <1s" % len(names))
    sys.exit(1)
if mode == "stranger":
    print("  ! 99:1  secret         gitleaks rule aws-access-token · value not shown\\n! 1 finding in 1 file · <1s")
    sys.exit(1)
for position, number, rule in hits:
    print("  ! %d:%d  secret         gitleaks rule %s · value not shown" % (position, number, rule))
if hits:
    print("      fix: rotate it, then remove it from the file")
for position in gone:
    print("  ✗ %d  not checked    gone" % position)
if gone:
    sys.stderr.write("error: %d of %d files could not be checked\\n" % (len(gone), len(names)))
    sys.exit(2)
if hits:
    flagged = len({hit[0] for hit in hits})
    cleans = " · %d files clean" % (len(names) - flagged) if len(names) > flagged else ""
    print("! %d findings in %d files%s · <1s" % (len(hits), flagged, cleans))
    sys.exit(1)
print(closing)
'''
