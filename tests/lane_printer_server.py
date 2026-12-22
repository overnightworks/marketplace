"""Run the lane printer for the workflow tests in a forked child per call, so that no call starts an interpreter.

Reads one JSON request per line on stdin, `{"calls": [[printer, [argument, ...]], ...], "cwd": ..., "env": {...}}`, and
answers each with one JSON line on stdout, `{"stdout": ..., "stderr": ...}`, of what its calls printed; a call that
fails ends its request, as `&&` does. Ends when stdin closes, so with the test process that holds it.

The server loads what the printer imports and, when COVERAGE_RCFILE is set, starts coverage.py before it forks, and
every child writes a coverage data file of its own.
"""

from __future__ import annotations

import json
import os
import runpy
import sys
import tempfile
import traceback
from pathlib import Path
from typing import TYPE_CHECKING, TypedDict

if TYPE_CHECKING:
    from coverage import Coverage

PRINTER = Path(__file__).resolve().parent.parent / "plugins/atelier/lane/printer.py"


class Request(TypedDict):
    """One line the harness sends: the printer calls of a command line, and where and with what they run."""

    calls: list[tuple[str, list[str]]]
    cwd: str
    env: dict[str, str]


def exit_status(printer: str, arguments: list[str], cwd: str, environment: dict[str, str]) -> int:
    """Run one printer call in this forked child as `python3` would, and return the status it would exit with."""
    try:
        os.chdir(cwd)
        os.environ.clear()
        os.environ.update(environment)
        tempfile.tempdir = None  # the server's own temporary files have cached its TMPDIR
        sys.argv = [printer, *arguments]
        runpy.run_path(printer, run_name="__main__")
    except SystemExit as ended:
        if isinstance(ended.code, str):
            sys.stderr.write(ended.code + "\n")
            return 1
        return ended.code or 0
    except BaseException:
        traceback.print_exc()
        return 1
    return 0


def answer(request: Request, measure: Coverage | None) -> dict[str, str]:
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        for printer, arguments in request["calls"]:
            child = os.fork()
            if child == 0:
                status = 1
                try:
                    # The server's stdin holds the next requests, which no command of a call may read.
                    os.dup2(os.open(os.devnull, os.O_RDONLY), 0)
                    os.dup2(out.fileno(), 1)
                    os.dup2(err.fileno(), 2)
                    status = exit_status(printer, arguments, request["cwd"], request["env"])
                    if measure:
                        measure.stop()
                        measure.save()
                    sys.stdout.flush()
                    sys.stderr.flush()
                except BaseException:
                    # os._exit drops what would propagate, so the failure is printed here.
                    status = 1
                    traceback.print_exc()
                    sys.stdout.flush()
                    sys.stderr.flush()
                finally:
                    os._exit(status)
            if os.waitpid(child, 0)[1]:
                break
        out.seek(0)
        err.seek(0)
        return {"stdout": out.read().decode(errors="replace"), "stderr": err.read().decode(errors="replace")}


def main() -> None:
    # Running the printer's module body here loads what it imports, so no child does.
    runpy.run_path(str(PRINTER), run_name="preload")
    measure = None
    if "COVERAGE_RCFILE" in os.environ:
        import coverage

        measure = coverage.Coverage(config_file=os.environ["COVERAGE_RCFILE"], data_suffix=True)
        measure.start()
    for request in sys.stdin:
        sys.stdout.write(json.dumps(answer(json.loads(request), measure)) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
