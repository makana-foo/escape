import argparse
import difflib
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from decimal import Decimal


ROOT = Path(__file__).resolve().parents[2]
MODULE = "github.com/pulumi/pulumi/sdk/v3"
VERSION = "v3.283.0"
REVISION = "7642fa4892ea3fea59d47b1d54c40b87c85d41e2"
SUM = "h1:dMhvJz+ClwXqf//NOfGxpV8TJwdm1DDPQD6CiQkhxuQ="
PACKAGE = Path("go/common/esc/eval")
FIELDS = {"values", "secrets", "unknowns", "diagnostics"}
# Present only when a rotation produced new state.
OPTIONAL_FIELDS = {"patches"}


def command(args, **kwargs):
    return subprocess.run([str(arg) for arg in args], check=True, **kwargs)


def prepare_go(temp):
    local_go = Path.home() / ".local/bin/go"
    go = os.environ.get("GO") or shutil.which("go") or local_go
    env = {**os.environ, "GOWORK": "off", "PULUMI_ACCEPT": "false"}
    download = command([go, "mod", "download", "-json", f"{MODULE}@{VERSION}"],
                       stdout=subprocess.PIPE, env=env)
    sdk = json.loads(download.stdout)
    origin = sdk.get("Origin", {}).get("Hash")
    if sdk.get("Sum") != SUM or (origin is not None and origin != REVISION):
        raise ValueError(f"downloaded SDK does not match {MODULE}@{VERSION} ({REVISION})")
    # Go forbids overlays inside GOMODCACHE. Leave the verified download
    # untouched and compile the reference against a temporary copy.
    module = temp / "sdk"
    shutil.copytree(sdk["Dir"], module)
    package = module / PACKAGE
    overlay = temp / "overlay.json"
    overlay.write_text(json.dumps({"Replace": {
        str(package / "esc_reference_test.go"): str(Path(__file__).with_name("reference_test.go")),
    }}), encoding="utf-8")
    binary = temp / "esc-reference"
    command([go, "test", "-mod=readonly", "-c", "-overlay", overlay, "-o", binary, f"./{PACKAGE}"],
            cwd=module, env=env)
    return binary, package, env


def prepare_blood(temp, binary):
    if binary is not None:
        return binary.resolve()
    binary = temp / "esc-blood"
    command([os.environ.get("BLOOD", "blood"), "build", "esc_fixture.main", "--release", "-o", binary], cwd=ROOT)
    return binary


def decode_json(data):
    def reject_constant(value):
        raise ValueError(f"invalid JSON constant {value}")

    def unique_keys(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError(f"duplicate JSON key {key!r}")
            obj[key] = value
        return obj

    return json.loads(data, parse_int=Decimal, parse_float=Decimal,
                      parse_constant=reject_constant, object_pairs_hook=unique_keys)


def decode_envelope(data):
    result = decode_json(data)
    if (not isinstance(result, dict) or result.keys() - OPTIONAL_FIELDS != FIELDS
            or not isinstance(result["values"], dict)):
        raise ValueError("expected JSON envelope with values object and secrets, unknowns, diagnostics arrays")
    result.get("patches", []).sort(key=lambda patch: patch["path"])
    for field in FIELDS - {"values"}:
        values = result[field]
        if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
            raise ValueError(f"{field} must be an array of strings")
        values.sort()
    return result


def equal(left, right):
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(equal(value, right[key]) for key, value in left.items())
    if isinstance(left, list):
        return len(left) == len(right) and all(equal(a, b) for a, b in zip(left, right))
    return left == right


def render(value):
    # Preserve exact JSON numbers in the diff, including large fixture integers.
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, list):
        return "[" + ", ".join(map(render, value)) + "]"
    if isinstance(value, dict):
        return "{\n" + ",\n".join(json.dumps(k) + ": " + render(v) for k, v in sorted(value.items())) + "\n}"
    return json.dumps(value, ensure_ascii=False)


def strip_absent_values(value):
    """Drops fields that Go decodes to their zero value whether they are present or not: `"value": null` in
    ESC Value objects (those with a trace), and empty `environment` and `type` strings. The golden files were
    written by a marshaller that omitted them. User data under the *Json fields is left alone."""
    if isinstance(value, dict):
        return {key: strip_absent_values(child) for key, child in value.items()
                if not (key == "value" and child is None and "trace" in value)
                and not (key in ("environment", "type") and child == "")}
    if isinstance(value, list):
        return [strip_absent_values(child) for child in value]
    return value


def decode_golden(data):
    """An expected.json document, with diagnostics and patches in upstream's test order."""
    result = decode_json(data)
    if not isinstance(result, dict):
        raise ValueError("expected a JSON object")
    for field in ("check", "eval", "rotate", "rotatePatches"):
        if field in result:
            result[field] = strip_absent_values(result[field])

    def position(diagnostic):
        subject = diagnostic["Subject"]
        if subject is None:
            return (0, diagnostic["Summary"], 0, 0, render(diagnostic))
        start = subject["Start"]
        return (1, subject["Filename"], start["Line"], start["Column"], render(diagnostic))

    for field in ("loadDiags", "checkDiags", "evalDiags", "rotateDiags"):
        if field in result:
            result[field].sort(key=position)
    if "rotatePatches" in result:
        result["rotatePatches"].sort(key=lambda patch: patch["DocPath"])
    return result


def differences(expected, actual, path="$"):
    """The deepest places where two JSON documents differ."""
    if isinstance(expected, dict) and isinstance(actual, dict):
        for key in sorted(expected.keys() | actual.keys()):
            where = f"{path}[{json.dumps(key)}]"
            if key not in actual:
                yield f"{where}: missing, expected {render(expected[key])[:200]}"
            elif key not in expected:
                yield f"{where}: unexpected {render(actual[key])[:200]}"
            else:
                yield from differences(expected[key], actual[key], where)
    elif isinstance(expected, list) and isinstance(actual, list) and len(expected) == len(actual):
        for index, (left, right) in enumerate(zip(expected, actual)):
            yield from differences(left, right, f"{path}[{index}]")
    elif not equal(expected, actual):
        yield f"{path}: expected {render(expected)[:200]}, got {render(actual)[:200]}"


def compare_golden(name, golden, go_args, blood, source, env, blood_env, limit):
    """Compare Blood's whole output with upstream's golden file."""
    expected = decode_golden(golden)
    reference = decode_golden(command(go_args, input=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env).stdout)
    if not equal(expected, reference):
        raise ValueError("the Go reference does not reproduce expected.json: "
                         + next(differences(expected, reference)))
    result = command(blood, input=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=blood_env)
    found = list(differences(expected, decode_golden(result.stdout)))
    if not found:
        print(f"PASS {name}")
        return True
    print(f"FAIL {name}: {len(found)} differences")
    for line in found[:limit]:
        print(f"  {line}")
    return False


def invoke(args, source, engine, env):
    try:
        out = command(args, input=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        return decode_envelope(out.stdout)
    except subprocess.CalledProcessError as exc:
        raise ValueError(f"{engine} exited {exc.returncode}: {exc.stderr.decode(errors='replace').strip()}") from exc
    except (ValueError, OSError) as exc:
        raise ValueError(f"{engine}: {exc}") from exc


def print_diff(expected, actual):
    sys.stdout.writelines(difflib.unified_diff(
        (render(expected) + "\n").splitlines(keepends=True),
        (render(actual) + "\n").splitlines(keepends=True), fromfile="Go", tofile="Blood"))


def timed(args, source, engine, expected, repeats, samples, env):
    durations = []
    for _ in range(samples):
        start = time.perf_counter_ns()
        out = command(args + [repeats], input=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        durations.append((time.perf_counter_ns() - start) / repeats)
        envelope = decode_envelope(out.stdout)
        if not equal(expected, envelope):
            raise ValueError(f"{engine} changed its output under repetition")
    return statistics.median(durations)


def positive(value):
    parsed = int(value)
    if parsed < 1:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return parsed


def crypt(blood_bin):
    """Compare secret rewriting byte for byte with upstream's crypt corpus."""
    with tempfile.TemporaryDirectory(prefix="esc-crypt-") as directory:
        temp = Path(directory)
        _, package, _ = prepare_go(temp)
        blood = prepare_blood(temp, blood_bin)
        passed = failed = 0
        for plaintext in sorted((package / "testdata/crypt").glob("*.plaintext.yaml")):
            name = plaintext.name.removesuffix(".plaintext.yaml")
            ciphertext = plaintext.with_name(f"{name}.ciphertext.yaml")
            for direction, source, expected in (("encrypt", plaintext, ciphertext), ("decrypt", ciphertext, plaintext)):
                result = subprocess.run([str(blood)], input=source.read_bytes(), capture_output=True,
                                        env={**os.environ, "ESC_NAME": name, "ESC_REWRITE": direction})
                if result.returncode == 0 and result.stdout == expected.read_bytes():
                    print(f"PASS {name} {direction}")
                    passed += 1
                else:
                    print(f"FAIL {name} {direction}: {result.stderr.decode(errors='replace').strip() or 'different bytes'}")
                    failed += 1
        print(f"{passed} passed, {failed} failed")
        return int(bool(failed or not passed))


def emit(blood_bin):
    """Compare every document either engine writes: secret rewriting of all upstream definitions,
    and patches from rotations and from the cases beside this file. Upstream re-marshals whole
    documents while Blood edits them in place, so both are first re-marshaled by go-yaml."""
    with tempfile.TemporaryDirectory(prefix="esc-emit-") as directory:
        temp = Path(directory)
        go, package, go_env = prepare_go(temp)
        blood = prepare_blood(temp, blood_bin)
        cases = Path(__file__).with_name("emit-cases")
        documents = sorted((package / "testdata/eval").glob("*/env.yaml")) + sorted(cases.glob("*.yaml"))
        passed = failed = 0

        def compare(label, source, settings, name, root):
            nonlocal passed, failed
            go_run = subprocess.run([str(go), "--esc-reference", name, str(root), "1"], input=source,
                                    capture_output=True, env={**go_env, **settings})
            run = subprocess.run([str(blood)], input=source, capture_output=True, env={
                **os.environ, **settings, "ESC_NAME": name,
                "ESC_ENVIRONMENTS": json.dumps({p.relative_to(root).with_suffix("").as_posix(): p.read_text(encoding="utf-8")
                                                for p in root.rglob("*.yaml")}),
                "ESC_CONTEXT": '{"pulumi":{"user":{"id":"USER_123"}}}'})
            # Documents upstream refuses have no expected output.
            if go_run.returncode != 0:
                return
            def canonical(document):
                return command([go, "--esc-reference", name, str(root), "1"], input=document,
                               capture_output=True, env={**go_env, "ESC_CANONICAL": "2"}).stdout

            if run.returncode == 0:
                expected, actual = canonical(go_run.stdout), canonical(run.stdout)
                if expected == actual:
                    passed += 1
                    return
                go_run.stdout, run.stdout = expected, actual
            failed += 1
            print(f"FAIL {label}: {run.stderr.decode(errors='replace').strip()[:200]}")
            sys.stdout.writelines(list(difflib.unified_diff(
                go_run.stdout.decode(errors="replace").splitlines(keepends=True),
                run.stdout.decode(errors="replace").splitlines(keepends=True), fromfile="Go", tofile="Blood"))[:30])

        for document in documents:
            upstream = document.parent != cases
            name = document.parent.name if upstream else document.stem
            root = document.parent
            source = document.read_bytes()
            encrypted = subprocess.run([str(go), "--esc-reference", name, str(root), "1"], input=source,
                                       capture_output=True, env={**go_env, "ESC_REWRITE": "encrypt"})
            compare(f"{name} encrypt", source, {"ESC_REWRITE": "encrypt"}, name, root)
            if encrypted.returncode == 0:
                compare(f"{name} decrypt", encrypted.stdout, {"ESC_REWRITE": "decrypt"}, name, root)
            patches = document.with_suffix(".json")
            overrides = document.parent / "overrides.json"
            if not upstream and patches.exists():
                compare(f"{name} patch", source, {"ESC_APPLY": "1", "ESC_PATCHES": patches.read_text()}, name, root)
            elif not upstream or (overrides.exists() and json.loads(overrides.read_bytes()).get("rotate")):
                paths = json.loads(overrides.read_bytes()).get("rotatePaths") if upstream else None
                compare(f"{name} rotate", source,
                        {"ESC_APPLY": "1", "ESC_ROTATE_PATHS": json.dumps(paths or [])}, name, root)
        print(f"{passed} passed, {failed} failed")
        return int(bool(failed or not passed))


def main(mode):
    if mode == "emit":
        parser = argparse.ArgumentParser(prog="esc-emit")
        parser.add_argument("--blood-bin", type=Path)
        return emit(parser.parse_args(sys.argv[2:]).blood_bin)
    if mode == "crypt":
        parser = argparse.ArgumentParser(prog="esc-crypt")
        parser.add_argument("--blood-bin", type=Path)
        return crypt(parser.parse_args(sys.argv[2:]).blood_bin)
    bench = mode == "bench"
    parser = argparse.ArgumentParser(prog=f"esc-{mode}")
    parser.add_argument("fixtures", nargs="*", metavar="FIXTURE", help=(
        "benchmark fixture names (default: a spread of diagnostic-free fixtures)" if bench else
        "upstream evaluator fixture names (default: all)"))
    parser.add_argument("--blood-bin", type=Path, help="use a prebuilt esc_fixture binary instead of building it")
    if bench:
        parser.add_argument("--repeats", type=positive, default=5000,
                            help="evaluations per process, enough to amortize startup (default: 5000)")
        parser.add_argument("--samples", type=positive, default=3, help="processes per engine (default: 3)")
    else:
        parser.add_argument("--check", action="store_true", help="compare symbolic check instead of opening environments")
        parser.add_argument("--rotate", action="store_true", help="compare rotation for the fixtures that request it")
        parser.add_argument("--golden", action="store_true",
                            help="compare the whole output with upstream's expected.json, for every mode at once")
        parser.add_argument("--diffs", type=positive, default=10, help="differences to print per fixture (default: 10)")
    options = parser.parse_args(sys.argv[2:])

    with tempfile.TemporaryDirectory(prefix=f"esc-{mode}-") as directory:
        temp = Path(directory)
        go, package, go_env = prepare_go(temp)
        fixtures = package / "testdata/eval"
        available = {path.name for path in fixtures.iterdir() if (path / "expected.json").is_file()}
        names = options.fixtures or (["literals", "interp", "builtin-concat", "builtin-toYAML",
                                      "secret-objects", "open", "import-merge"] if bench else sorted(available))
        missing = set(names) - available
        if missing:
            parser.error("unknown fixture(s): " + ", ".join(sorted(missing)))
        if not bench:
            command([go, "-test.run=^TestEval$"], cwd=package, env=go_env)

        blood = [prepare_blood(temp, options.blood_bin)]
        passed = failed = 0
        for name in names:
            fixture = fixtures / name
            source = (fixture / "env.yaml").read_bytes()
            overrides = fixture / "overrides.json"
            settings = json.loads(overrides.read_bytes()) if overrides.exists() else {}
            root_name = settings.get("rootEnvironment") or name
            go_args = [go, "--esc-reference", root_name, fixture]
            projected_env = {
                **go_env,
                "ESC_CHECK": "1" if not bench and options.check else "0",
                "ESC_SHOW_SECRETS": "1" if settings.get("showSecrets") else "0",
                "ESC_ROTATE": "1" if not bench and options.rotate and settings.get("rotate") else "0",
                "ESC_ROTATE_PATHS": json.dumps(settings.get("rotatePaths") or []),
            }
            blood_env = {
                **projected_env,
                "ESC_NAME": root_name,
                "ESC_ENVIRONMENTS": json.dumps({
                    path.relative_to(fixture).with_suffix("").as_posix(): path.read_text(encoding="utf-8")
                    for path in fixture.rglob("*.yaml")
                }),
                "ESC_CONTEXT": '{"pulumi":{"user":{"id":"USER_123"}}}',
            }
            try:
                if not bench and options.golden:
                    golden_env = {"ESC_GOLDEN": "1", "ESC_ROTATE": "1" if settings.get("rotate") else "0"}
                    if compare_golden(name, (fixture / "expected.json").read_bytes(), go_args + [1], blood, source,
                                      {**projected_env, **golden_env}, {**blood_env, **golden_env}, options.diffs):
                        passed += 1
                    else:
                        failed += 1
                    continue
                expected = invoke(go_args + [1], source, "Go", projected_env)
                actual = invoke(blood, source, "Blood", blood_env)
                if not equal(expected, actual):
                    print(f"FAIL {name}: different projected output")
                    print_diff(expected, actual)
                    failed += 1
                    continue
                if bench:
                    if expected["diagnostics"]:
                        raise ValueError("fixture evaluates with diagnostics; choose a successful workload")
                    go_time = timed(go_args, source, "Go", expected, options.repeats, options.samples, projected_env)
                    blood_time = timed(blood, source, "Blood", actual, options.repeats, options.samples, blood_env)
                    print(f"{name}: Go {go_time:,.0f} ns/op; Blood {blood_time:,.0f} ns/op; "
                          f"Blood/Go {blood_time / go_time:.2f}x")
                else:
                    print(f"PASS {name}")
                passed += 1
            except (ValueError, OSError, subprocess.CalledProcessError) as exc:
                print(f"FAIL {name}: {exc}")
                failed += 1
        print(f"{passed} passed, {failed} failed")
        return int(bool(failed))


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1]))
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(f"ESC harness: {exc}")
