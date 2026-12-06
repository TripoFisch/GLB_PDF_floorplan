"""Atomic build & deploy script for Bay Scallop FloorPlan Extractor -> CT 703 (/srv/tripofisch/current/floorplan-app).

Follows the same clean-main release guard and atomic SHA-256 verified upload pattern as
TripoFisch/tripofischwebpage/scripts/deploy.py:
    python scripts/deploy.py             # test, build (--base=/app/), verify clean origin/main, deploy
    python scripts/deploy.py --dry-run   # test & build, preview files without modifying CT 703
"""
import argparse
import base64
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = REPO_ROOT / "dist"
REMOTE_SUBDIR = "floorplan-app"
TEXT_EXTENSIONS = {".html", ".css", ".js", ".mjs", ".json", ".txt", ".svg", ".xml", ".md"}


def npm_cmd() -> str:
    return shutil.which("npm.cmd") or shutil.which("npm") or "npm"


def read_normalized(path: Path) -> bytes:
    data = path.read_bytes()
    if path.suffix.lower() in TEXT_EXTENSIONS:
        data = data.replace(b"\r\n", b"\n")
    return data


def require_clean_origin_main(root: Path) -> str:
    def git(*args: str) -> str:
        res = subprocess.run(["git", *args], cwd=root, text=True, capture_output=True, check=True)
        return res.stdout.strip()

    git("fetch", "origin", "refs/heads/main:refs/remotes/origin/main")
    commit = git("rev-parse", "HEAD")
    try:
        git("merge-base", "--is-ancestor", commit, "origin/main")
    except subprocess.CalledProcessError as exc:
        raise SystemExit("Deployment refused: push/merge HEAD into origin/main first.") from exc

    try:
        git("diff", "--cached", "--exit-code", "--no-ext-diff", "--")
        git("diff", "--exit-code", "--no-ext-diff", "--")
    except subprocess.CalledProcessError as exc:
        raise SystemExit("Deployment refused: working tree has uncommitted tracked changes.") from exc

    return commit


def run_tests_and_build(base_path: str = "/floorplan/app/", skip_tests: bool = False) -> None:
    npm = npm_cmd()
    if not skip_tests:
        subprocess.run([npm, "test", "--", "--run"], cwd=REPO_ROOT, check=True)
    subprocess.run([npm, "run", "build", "--", f"--base={base_path}"], cwd=REPO_ROOT, check=True)


def collect_dist_files() -> dict[str, tuple[bytes, str]]:
    if not DIST_DIR.is_dir():
        raise SystemExit(f"Build directory missing: {DIST_DIR}")
    files: dict[str, tuple[bytes, str]] = {}
    for p in sorted(DIST_DIR.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(DIST_DIR).as_posix()
        data = read_normalized(p)
        files[rel] = (data, hashlib.sha256(data).hexdigest())
    return files


def deploy_to_ct703(files: dict[str, tuple[bytes, str]]) -> dict:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=6) as t:
        for rel, (data, _) in sorted(files.items()):
            ti = tarfile.TarInfo(name=rel)
            ti.size = len(data)
            ti.mode = 0o644
            t.addfile(ti, io.BytesIO(data))
    payload = buf.getvalue()

    manifest = sorted(files.keys())
    remote_py = f"""
import fcntl, hashlib, io, json, os, sys, tarfile, tempfile
from pathlib import Path

lock = open('/run/lock/floorplan-app-deploy.lock', 'w')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
cur = Path('/srv/tripofisch/current').resolve()
assert cur.is_dir(), cur
target_dir = cur / {json.dumps(REMOTE_SUBDIR)}
target_dir.mkdir(parents=True, exist_ok=True)
expected_set = set({json.dumps(manifest)})

data = sys.stdin.buffer.read()
verified, written, skipped = {{}}, [], []
with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as t:
    for m in t.getmembers():
        assert m.isfile() and '..' not in Path(m.name).parts
        content = t.extractfile(m).read()
        want = hashlib.sha256(content).hexdigest()
        dst = target_dir / m.name
        if dst.is_file() and hashlib.sha256(dst.read_bytes()).hexdigest() == want:
            verified[m.name] = want
            skipped.append(m.name)
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix='.deploy-', dir=str(dst.parent))
        try:
            with os.fdopen(fd, 'wb') as fh:
                fh.write(content)
            os.chmod(tmp_name, 0o644)
            os.replace(tmp_name, dst)
        except Exception:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise
        verified[m.name] = hashlib.sha256(dst.read_bytes()).hexdigest()
        written.append(m.name)

# Prune stale fingerprinted files under assets/ no longer in manifest
removed = []
assets_dir = target_dir / 'assets'
if assets_dir.is_dir():
    for old in sorted(assets_dir.rglob('*')):
        if old.is_file():
            rel = old.relative_to(target_dir).as_posix()
            if rel not in expected_set:
                old.unlink()
                removed.append(rel)

print(json.dumps({{
    "target": str(target_dir),
    "verified": verified,
    "written": written,
    "skipped": skipped,
    "removed": removed,
    "bytes": len(data),
}}))
"""
    b64 = base64.b64encode(remote_py.encode("utf-8")).decode("ascii")
    cmd = f"pct exec 703 -- python3 -c \"import base64; exec(base64.b64decode('{b64}').decode())\""
    proc = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "webserver", cmd],
        input=payload,
        capture_output=True,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout.decode("utf-8", errors="replace"))
        sys.stderr.write(proc.stderr.decode("utf-8", errors="replace"))
        raise SystemExit(f"Remote CT 703 deploy failed (rc={proc.returncode})")

    res = json.loads(proc.stdout.decode("utf-8"))
    for rel, (_, want_hash) in files.items():
        got = res["verified"].get(rel)
        assert got == want_hash, f"SHA-256 mismatch for {rel}: expected {want_hash}, got {got}"
    return res


def main() -> None:
    t0 = time.perf_counter()
    parser = argparse.ArgumentParser(description="Build & atomically deploy floorplan-app -> CT 703.")
    parser.add_argument("--dry-run", action="store_true", help="Build and inspect without modifying CT 703.")
    parser.add_argument("--skip-tests", action="store_true", help="Skip running vitest before building.")
    parser.add_argument("--base", default="/floorplan/app/", help="Vite --base path (default: /floorplan/app/).")
    args = parser.parse_args()

    run_tests_and_build(base_path=args.base, skip_tests=args.skip_tests)
    files = collect_dist_files()

    if args.dry_run:
        print(f"Dry run ({len(files)} files ready for /{REMOTE_SUBDIR}/):")
        for rel, (data, _) in sorted(files.items()):
            print(f"  {rel} ({len(data):,} bytes)")
        print(f"Done in {time.perf_counter() - t0:.2f}s (no remote files modified).")
        return

    commit = require_clean_origin_main(REPO_ROOT)
    print(f"Verified clean source on origin/main: {commit}")
    res = deploy_to_ct703(files)
    print(f"Target: {res['target']}")
    for r in res["written"]:
        print(f"  [UPDATED] {r}")
    for r in res["removed"]:
        print(f"  [PRUNED]  {r}")
    if res["skipped"]:
        print(f"  ({len(res['skipped'])} file(s) already identical on CT 703)")
    print(
        f"Deployed {len(res['written'])} written, {len(res['skipped'])} unchanged, "
        f"{len(res['removed'])} pruned ({res['bytes']:,} gz bytes) in {time.perf_counter() - t0:.2f}s."
    )


if __name__ == "__main__":
    main()
