import argparse
import difflib
import html
import json
import os
from pathlib import Path
import platform
import random
import re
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


def syntax(blood_bin, limit):
    """Compare the whole output for malformed and unusual definitions with the Go evaluator's."""
    with tempfile.TemporaryDirectory(prefix="esc-syntax-") as directory:
        temp = Path(directory)
        go, _, go_env = prepare_go(temp)
        blood = prepare_blood(temp, blood_bin)
        cases = json.loads(Path(__file__).with_name("syntax-cases.json").read_text(encoding="utf-8"))
        root = temp / "environments"
        root.mkdir()
        passed = failed = unreadable = 0
        for index, case in enumerate(cases):
            settings = {"ESC_GOLDEN": "1", "ESC_CONTEXT": '{"pulumi":{"user":{"id":"USER_123"}}}'}
            source = case.encode()
            reference = subprocess.run([str(go), "--esc-reference", "syntax", str(root), "1"], input=source,
                                       capture_output=True, env={**go_env, **settings})
            run = subprocess.run([str(blood)], input=source, capture_output=True, timeout=20,
                                 env={**os.environ, **settings, "ESC_NAME": "syntax"})
            # Where upstream itself crashes there is nothing to conform to.
            if reference.returncode != 0:
                unreadable += 1
                if run.returncode not in (0, 1):
                    print(f"FAIL case {index} {case!r}: Blood crashed with {run.returncode}")
                    failed += 1
                continue
            try:
                expected = decode_golden(reference.stdout)
                if run.returncode != 0:
                    raise ValueError(f"Blood exited {run.returncode}: {run.stderr.decode(errors='replace').strip()[:200]}")
                found = list(differences(expected, decode_golden(run.stdout)))
            except ValueError as exc:
                found = [str(exc)]
            if found:
                failed += 1
                print(f"FAIL case {index} {case!r}: {len(found)} differences")
                for line in found[:limit]:
                    print(f"  {line[:300]}")
            else:
                passed += 1
        print(f"{passed} passed, {failed} failed, {unreadable} upstream crashes")
        return int(bool(failed or not passed))


CONTEXT = '{"pulumi":{"user":{"id":"USER_123"}}}'
BENCH_FIXTURES = ["literals", "interp", "builtin-concat", "builtin-toYAML", "secret-objects", "open", "import-merge",
                  "omnibus"]
RESULTS = ROOT / "benchmarks"


def generated(keys):
    """A larger definition than upstream's fixtures: references, interpolation and builtins."""
    lines = ["values:", "  k0:", "    name: service-0", "    port: 8000"]
    for i in range(1, keys):
        lines += [f"  k{i}:", f"    name: service-{i}", f"    port: {8000 + i}",
                  f"    url: http://${{k{i - 1}.name}}:${{k{i - 1}.port}}/",
                  "    tags: {fn::join: [\",\", [a, b, c]]}", f"    token: {{fn::secret: t{i}}}"]
    return "\n".join(lines) + "\n"


def cpu_name():
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or platform.machine()


def revision():
    head = subprocess.run(["git", "rev-parse", "--short=12", "HEAD"], cwd=ROOT, capture_output=True, text=True)
    dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no", "--", "*.blood", "tools", "scripts"],
                           cwd=ROOT, capture_output=True, text=True)
    return head.stdout.strip() + ("-dirty" if dirty.stdout.strip() else "")


def chart(report):
    """Horizontal bars of median time per operation, each workload scaled to its slower engine."""
    rows = report["workloads"]
    height = 130 + 58 * len(rows)
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="900" height="{height}" viewBox="0 0 900 {height}" '
           'font-family="system-ui, sans-serif" font-size="13">',
           '<rect width="100%" height="100%" fill="#ffffff"/>',
           '<text x="20" y="28" font-size="18" font-weight="600" fill="#1f2328">ESC evaluation: median time per operation (lower is better)</text>',
           '<text x="20" y="50" fill="#59636e">Parse, evaluate with full traces, serialize the whole environment. Bars are scaled per workload.</text>',
           '<rect x="20" y="64" width="12" height="12" fill="#2f81f7"/><text x="38" y="75" fill="#1f2328">Go (pulumi/esc)</text>',
           '<rect x="160" y="64" width="12" height="12" fill="#e8590c"/><text x="178" y="75" fill="#1f2328">Blood (this repo)</text>']
    for index, row in enumerate(rows):
        y = 96 + 58 * index
        slowest = max(row["go_ns"], row["blood_ns"])
        out.append(f'<text x="20" y="{y + 25}" fill="#1f2328">{html.escape(row["name"])}</text>')
        for offset, key, color in ((0, "go_ns", "#2f81f7"), (20, "blood_ns", "#e8590c")):
            width = 500 * row[key] / slowest
            label = f'{row[key] / 1000:,.1f} µs'
            if key == "blood_ns":
                label += f' ({row["blood_ns"] / row["go_ns"]:.2f}× Go)'
            out.append(f'<rect x="200" y="{y + offset}" width="{width:.1f}" height="17" fill="{color}"/>'
                       f'<text x="{208 + width:.1f}" y="{y + offset + 13}" fill="#1f2328">{label}</text>')
    y = height - 26
    out.append(f'<text x="20" y="{y}" fill="#59636e">{html.escape(report["cpu"])} · revision {report["revision"]} · '
               f'<a href="../BENCHMARKS.md"><tspan fill="#0969da">method: BENCHMARKS.md</tspan></a></text>')
    out.append(f'<text x="20" y="{y + 18}" fill="#59636e">reproduce: scripts/esc-bench · source: '
               '<a href="../tools/esc-reference/esc-harness.py"><tspan fill="#0969da">tools/esc-reference/esc-harness.py</tspan></a></text>')
    out.append("</svg>")
    return "\n".join(out) + "\n"


def results_table(report):
    lines = ["# Benchmark results", "",
             "Generated by `scripts/esc-bench --write`; do not edit. Method and caveats: [BENCHMARKS.md](../BENCHMARKS.md).",
             "", "![Median time per operation, Go and Blood](results.svg)", "",
             f"- Revision: `{report['revision']}`", f"- CPU: {report['cpu']} ({report['threads']} threads)",
             f"- OS: {report['os']}", f"- Go: `{report['go']}`", f"- Blood: `{report['blood']}`",
             f"- Reference: `{report['reference']}`", f"- Samples per engine: {report['samples']}", "",
             "| Workload | Go µs/op (min–max) | Blood µs/op (min–max) | Blood / Go |", "|---|---:|---:|---:|"]
    for row in report["workloads"]:
        cell = lambda key: f"{row[key + '_ns'] / 1000:,.1f} ({row[key + '_min_ns'] / 1000:,.1f}–{row[key + '_max_ns'] / 1000:,.1f})"
        lines.append(f"| {row['name']} | {cell('go')} | {cell('blood')} | {row['blood_ns'] / row['go_ns']:.2f} |")
    return "\n".join(lines) + "\n"


def bench(options):
    """Time both engines doing the same work, after checking that they produce the same result."""
    with tempfile.TemporaryDirectory(prefix="esc-bench-") as directory:
        temp = Path(directory)
        go, package, go_env = prepare_go(temp)
        blood = prepare_blood(temp, options.blood_bin)
        workloads = []
        for name in options.workloads or BENCH_FIXTURES + ["generated-200"]:
            if name.startswith("generated-"):
                root = temp / name
                root.mkdir()
                source = generated(int(name.split("-")[1])).encode()
            else:
                root = package / "testdata/eval" / name
                source = (root / "env.yaml").read_bytes()
            go_args = [str(go), "--esc-reference", name, str(root)]
            settings = {"ESC_BENCH": "1"}
            engines = {
                "go": (lambda n, a=go_args: a + [str(n)], {**go_env, **settings}),
                "blood": (lambda n: [str(blood), str(n)], {
                    **os.environ, **settings, "ESC_NAME": name, "ESC_CONTEXT": CONTEXT,
                    "ESC_ENVIRONMENTS": json.dumps({p.relative_to(root).with_suffix("").as_posix():
                                                    p.read_text(encoding="utf-8") for p in root.rglob("*.yaml")})}),
            }

            def run(engine, repeats):
                args, env = engines[engine]
                start = time.perf_counter_ns()
                out = command(args(repeats), input=source, stdout=subprocess.PIPE, env=env)
                return (time.perf_counter_ns() - start), out.stdout

            expected, actual = (decode_golden(run(engine, 1)[1]) for engine in ("go", "blood"))
            if not equal(expected, actual):
                raise ValueError(f"{name}: engines disagree: {next(differences(expected, actual))}")
            row = {"name": name}
            for engine in ("go", "blood"):
                # Enough repetitions that process startup is a small part of each sample.
                repeats = max(20, int(options.seconds * 1e9 / (run(engine, 20)[0] / 20)))
                times = [run(engine, repeats)[0] / repeats for _ in range(options.samples)]
                row |= {f"{engine}_ns": statistics.median(times), f"{engine}_min_ns": min(times),
                        f"{engine}_max_ns": max(times), f"{engine}_repeats": repeats}
            workloads.append(row)
            print(f"{name}: Go {row['go_ns'] / 1000:,.1f} µs/op; Blood {row['blood_ns'] / 1000:,.1f} µs/op; "
                  f"Blood/Go {row['blood_ns'] / row['go_ns']:.2f}x", flush=True)
        if options.write:
            local_go = os.environ.get("GO") or shutil.which("go") or Path.home() / ".local/bin/go"
            report = {
                "revision": revision(), "cpu": cpu_name(), "threads": os.cpu_count(), "os": platform.platform(),
                "go": command([local_go, "version"], capture_output=True, text=True).stdout.strip(),
                "blood": command([os.environ.get("BLOOD", "blood"), "--version"], capture_output=True, text=True).stdout.strip(),
                "reference": f"{MODULE}@{VERSION} ({REVISION})", "samples": options.samples, "workloads": workloads,
            }
            RESULTS.mkdir(exist_ok=True)
            (RESULTS / "results.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
            (RESULTS / "results.svg").write_text(chart(report), encoding="utf-8")
            (RESULTS / "RESULTS.md").write_text(results_table(report), encoding="utf-8")
    return 0


def edit_distance(a, b):
    a, b = a.lower().replace("_", ""), b.lower().replace("_", "")
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        previous, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            previous, row[j] = row[j], min(previous + (x != y), row[j] + 1, row[j - 1] + 1)
    return row[-1]


def is_tie(line):
    """A difference upstream does not determine: it suggests a property name by iterating a Go map,
    so two names at the same distance are chosen between at random."""
    pattern = r'unknown property \\"(.*?)\\"; did you mean \\"(.*?)\\"\?"'
    found = re.findall(pattern, line)
    return (len(found) == 2 and found[0][0] == found[1][0]
            and edit_distance(*found[0]) == edit_distance(*found[1]))


def mutate(rng, document):
    alphabet = list(" \n\t:-[]{},'\"#&*!|>%@?.$\\abc123~é") + [
        "fn::", "${", "  ", "\n  ", "---\n", ": ", "- ", "environments.", "imports.", "context."]
    for _ in range(rng.randint(1, 3)):
        at, operation = rng.randrange(len(document) + 1), rng.randrange(4)
        if operation == 0:
            document = document[:at] + rng.choice(alphabet) + document[at:]
        elif operation == 1:
            document = document[:at] + document[at + rng.randint(1, 4):]
        elif operation == 2:
            document = document[:at] + rng.choice(alphabet) + document[at + 1:]
        else:
            lines = document.split("\n")
            source, target = rng.randrange(len(lines)), rng.randrange(len(lines))
            lines.insert(target, lines[source])
            document = "\n".join(lines)
    return document


def fuzz(options):
    """Compare the whole output for randomly mutated definitions with the Go evaluator's."""
    rng = random.Random(options.seed)
    with tempfile.TemporaryDirectory(prefix="esc-fuzz-") as directory:
        temp = Path(directory)
        go, package, go_env = prepare_go(temp)
        blood = prepare_blood(temp, options.blood_bin)
        root = temp / "environments"
        root.mkdir()
        documents = [p.read_text(encoding="utf-8") for p in sorted((package / "testdata/eval").glob("*/env.yaml"))]
        documents += json.loads(Path(__file__).with_name("syntax-cases.json").read_text(encoding="utf-8"))
        documents = [document for document in documents if document]
        settings = {"ESC_GOLDEN": "1", "ESC_CONTEXT": CONTEXT}
        compared = ties = 0
        failures = []
        for _ in range(options.count):
            document = mutate(rng, rng.choice(documents))
            source = document.encode()
            try:
                reference = subprocess.run([str(go), "--esc-reference", "syntax", str(root), "1"], input=source,
                                           capture_output=True, env={**go_env, **settings}, timeout=10)
            except subprocess.TimeoutExpired:
                continue
            try:
                run = subprocess.run([str(blood)], input=source, capture_output=True, timeout=10,
                                     env={**os.environ, **settings, "ESC_NAME": "syntax"})
            except subprocess.TimeoutExpired:
                failures.append((document, ["Blood timed out"]))
                continue
            if reference.returncode != 0:
                if run.returncode not in (0, 1):
                    failures.append((document, [f"Blood crashed with {run.returncode}"]))
                continue
            compared += 1
            try:
                if run.returncode != 0:
                    raise ValueError(f"Blood exited {run.returncode}: {run.stderr.decode(errors='replace')[:200]}")
                found = list(differences(decode_golden(reference.stdout), decode_golden(run.stdout)))
            except ValueError as exc:
                found = [str(exc)]
            if found and all(map(is_tie, found)):
                ties += 1
            elif found:
                failures.append((document, found[:3]))
        for document, found in sorted(failures, key=lambda failure: len(failure[0]))[:options.diffs]:
            print(f"FAIL {document!r}")
            for line in found:
                print(f"  {line[:300]}")
        print(f"seed {options.seed}: compared {compared}, differing {len(failures)}, nondeterministic ties {ties}")
        return int(bool(failures or not compared))


def main(mode):
    if mode == "bench":
        parser = argparse.ArgumentParser(prog="esc-bench")
        parser.add_argument("workloads", nargs="*", metavar="WORKLOAD",
                            help="fixture names or generated-N (default: the published set)")
        parser.add_argument("--blood-bin", type=Path)
        parser.add_argument("--samples", type=positive, default=7, help="processes per engine (default: 7)")
        parser.add_argument("--seconds", type=float, default=1.0, help="target duration of a sample (default: 1)")
        parser.add_argument("--write", action="store_true", help="write benchmarks/results.{json,svg} and RESULTS.md")
        return bench(parser.parse_args(sys.argv[2:]))
    if mode == "fuzz":
        parser = argparse.ArgumentParser(prog="esc-fuzz")
        parser.add_argument("--blood-bin", type=Path)
        parser.add_argument("--count", type=positive, default=8000)
        parser.add_argument("--seed", type=int, default=1)
        parser.add_argument("--diffs", type=positive, default=10)
        return fuzz(parser.parse_args(sys.argv[2:]))
    if mode == "syntax":
        parser = argparse.ArgumentParser(prog="esc-syntax")
        parser.add_argument("--blood-bin", type=Path)
        parser.add_argument("--diffs", type=positive, default=4)
        options = parser.parse_args(sys.argv[2:])
        return syntax(options.blood_bin, options.diffs)
    if mode == "emit":
        parser = argparse.ArgumentParser(prog="esc-emit")
        parser.add_argument("--blood-bin", type=Path)
        return emit(parser.parse_args(sys.argv[2:]).blood_bin)
    if mode == "crypt":
        parser = argparse.ArgumentParser(prog="esc-crypt")
        parser.add_argument("--blood-bin", type=Path)
        return crypt(parser.parse_args(sys.argv[2:]).blood_bin)
    parser = argparse.ArgumentParser(prog="esc-conformance")
    parser.add_argument("fixtures", nargs="*", metavar="FIXTURE", help="upstream evaluator fixture names (default: all)")
    parser.add_argument("--blood-bin", type=Path, help="use a prebuilt esc_fixture binary instead of building it")
    parser.add_argument("--check", action="store_true", help="compare symbolic check instead of opening environments")
    parser.add_argument("--rotate", action="store_true", help="compare rotation for the fixtures that request it")
    parser.add_argument("--golden", action="store_true",
                        help="compare the whole output with upstream's expected.json, for every mode at once")
    parser.add_argument("--diffs", type=positive, default=10, help="differences to print per fixture (default: 10)")
    options = parser.parse_args(sys.argv[2:])

    with tempfile.TemporaryDirectory(prefix="esc-conformance-") as directory:
        temp = Path(directory)
        go, package, go_env = prepare_go(temp)
        fixtures = package / "testdata/eval"
        available = {path.name for path in fixtures.iterdir() if (path / "expected.json").is_file()}
        names = options.fixtures or sorted(available)
        missing = set(names) - available
        if missing:
            parser.error("unknown fixture(s): " + ", ".join(sorted(missing)))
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
                "ESC_CHECK": "1" if options.check else "0",
                "ESC_SHOW_SECRETS": "1" if settings.get("showSecrets") else "0",
                "ESC_ROTATE": "1" if options.rotate and settings.get("rotate") else "0",
                "ESC_ROTATE_PATHS": json.dumps(settings.get("rotatePaths") or []),
            }
            blood_env = {
                **projected_env,
                "ESC_NAME": root_name,
                "ESC_ENVIRONMENTS": json.dumps({
                    path.relative_to(fixture).with_suffix("").as_posix(): path.read_text(encoding="utf-8")
                    for path in fixture.rglob("*.yaml")
                }),
                "ESC_CONTEXT": CONTEXT,
            }
            try:
                if options.golden:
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
