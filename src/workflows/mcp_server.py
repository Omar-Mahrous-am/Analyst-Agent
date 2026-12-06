
import asyncio
import os
import shutil
import sys
import tempfile
import uuid

from asyncio.subprocess import DEVNULL, PIPE
from pathlib import Path

from fastmcp import FastMCP
from pydantic import Field


mcp = FastMCP(
    name="Secure Python Runner",
    instructions=(
        "Runs Python code inside a Docker sandbox when available, "
        "falling back to local Python only when Docker is unavailable."
    ),
)

IMAGE = "python-sandbox"
TIMEOUT_SECONDS = 30
MAX_OUTPUT_CHARS = 5_000_000

WINDOWS_DOCKER_CANDIDATES = [
    Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
    / "Docker"
    / "Docker"
    / "resources"
    / "bin"
    / "docker.exe",

    Path(r"C:\ProgramData\DockerDesktop\version-bin\docker.exe"),
]


def _resolve_docker_executable() -> str | None:
    """Find Docker executable."""

    found = shutil.which("docker") or shutil.which("docker.exe")

    if found:
        return found

    for candidate in WINDOWS_DOCKER_CANDIDATES:
        if candidate.is_file():
            return str(candidate)

    return None


def _subprocess_env(extra_bin_dir: str | None = None) -> dict[str, str]:
    """Prepare subprocess environment."""

    env = os.environ.copy()

    if extra_bin_dir:
        current_path = env.get("PATH", "")
        path_parts = [
            p for p in current_path.split(os.pathsep) if p
        ]

        if extra_bin_dir not in path_parts:
            path_parts.insert(0, extra_bin_dir)

        env["PATH"] = os.pathsep.join(path_parts)

    env.setdefault("OPENBLAS_NUM_THREADS", "1")

    return env


def _format_output(
    stdout_bytes: bytes,
    stderr_bytes: bytes,
    prefix: str = "",
) -> str:

    out = stdout_bytes.decode(errors="replace")
    err = stderr_bytes.decode(errors="replace")

    result = f"{prefix}{out}" if prefix else out

    if err:
        result += f"\n[stderr]\n{err}"

    if len(result) > MAX_OUTPUT_CHARS:
        result = (
            result[:MAX_OUTPUT_CHARS]
            + "\n... (output truncated)"
        )

    return result or "(No output. Did you forget to use print()?)"


async def _docker_command(
    docker_exe: str,
    *args: str,
) -> tuple[int, bytes, bytes]:

    env = _subprocess_env(str(Path(docker_exe).parent))

    proc = await asyncio.create_subprocess_exec(
        docker_exe,
        *args,
        stdout=PIPE,
        stderr=PIPE,
        env=env,
    )

    stdout, stderr = await proc.communicate()

    return proc.returncode or 0, stdout, stderr


async def _check_docker(
    docker_exe: str,
) -> tuple[bool, str]:

    """Check whether Docker daemon is reachable."""

    try:
        code, stdout, stderr = await _docker_command(
            docker_exe,
            "info",
            "--format",
            "{{.ServerVersion}}",
        )

        if code != 0:
            return False, stderr.decode(errors="replace")

        return True, stdout.decode(errors="replace").strip()

    except (OSError, asyncio.SubprocessError) as exc:
        return False, str(exc)


async def _check_image(
    docker_exe: str,
) -> tuple[bool, str]:

    """Check whether the sandbox image exists locally."""

    try:
        code, stdout, stderr = await _docker_command(
            docker_exe,
            "image",
            "inspect",
            IMAGE,
        )

        if code != 0:
            return False, (
                f"Docker image '{IMAGE}' was not found locally.\n"
                f"Build it using:\n"
                "docker build -t python-sandbox "
                "-f src/workflows/Dockerfile.sandbox .\n\n"
                f"Docker output:\n"
                f"{stderr.decode(errors='replace')}"
            )

        return True, "Image available."

    except (OSError, asyncio.SubprocessError) as exc:
        return False, str(exc)


async def _run_in_docker(
    code: str,
    docker_exe: str,
) -> tuple[bool, str]:

    """
    Returns:
        (True, output)  -> Docker execution was attempted.
        (False, error)  -> Docker is unavailable; local fallback is allowed.
    """

    env = _subprocess_env(str(Path(docker_exe).parent))

    # 1. Check Docker daemon
    docker_available, docker_info = await _check_docker(docker_exe)

    if not docker_available:
        return False, (
            "Docker daemon is unavailable.\n"
            f"{docker_info}"
        )

    # 2. Check sandbox image
    image_exists, image_error = await _check_image(docker_exe)

    if not image_exists:
        return True, image_error

    # 3. Create unique container name
    name = f"sandbox-{uuid.uuid4().hex[:12]}"

    cmd = [
        docker_exe,
        "run",
        "--rm",
        "-i",
        "--name", name,

        # Network isolation
        "--network", "none",

        # Resource limits
        "--memory", "512m",
        "--memory-swap", "512m",
        "--cpus", "1",
        "--pids-limit", "128",

        # Filesystem restrictions
        "--read-only",
        "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m",

        # Security restrictions
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--user", "65534:65534",

        # Environment variables
        "-e", "HOME=/tmp",
        "-e", "MPLCONFIGDIR=/tmp",
        "-e", "OPENBLAS_NUM_THREADS=1",

        # Image and execution command
        IMAGE,
        "python",
        "-",
    ]

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=PIPE,
            stdout=PIPE,
            stderr=PIPE,
            env=env,
        )

    except OSError as exc:
        return False, f"Unable to start Docker process: {exc}"

    try:
        stdout, stderr = await asyncio.wait_for(
            proc.communicate(code.encode("utf-8")),
            timeout=TIMEOUT_SECONDS,
        )

    except asyncio.TimeoutError:

        # Kill the running container
        try:
            await asyncio.wait_for(
                _docker_command(
                    docker_exe,
                    "kill",
                    name,
                ),
                timeout=5,
            )
        except (OSError, asyncio.TimeoutError):
            pass

        if proc.returncode is None:
            proc.kill()

        await proc.communicate()

        return True, (
            f"Execution stopped: exceeded the "
            f"{TIMEOUT_SECONDS}s timeout. "
            "Check for an infinite loop."
        )

    # 4. Handle execution results
    if proc.returncode == 137:
        return True, "Execution stopped: memory limit exceeded."

    if proc.returncode != 0 and not stdout:
        err_text = stderr.decode(errors="replace")

        return True, (
            "Docker sandbox execution failed.\n"
            f"Exit code: {proc.returncode}\n"
            f"{err_text}"
        )

    return True, _format_output(stdout, stderr)


async def _run_locally(code: str) -> str:

    """
    Local fallback.
    Only used when Docker daemon is unavailable.
    """

    with tempfile.TemporaryDirectory(
        prefix="py_local_runner_"
    ) as tmp_dir:

        tmp_path = Path(tmp_dir)

        env = _subprocess_env()

        env["HOME"] = str(tmp_path)
        env["MPLCONFIGDIR"] = str(tmp_path)

        try:
            proc = await asyncio.create_subprocess_exec(
                sys.executable,
                "-",
                stdin=PIPE,
                stdout=PIPE,
                stderr=PIPE,
                cwd=str(tmp_path),
                env=env,
            )

        except OSError as exc:
            return f"Local Python execution failed: {exc}"

        try:
            stdout, stderr = await asyncio.wait_for(
                proc.communicate(code.encode("utf-8")),
                timeout=TIMEOUT_SECONDS,
            )

        except asyncio.TimeoutError:
            proc.kill()
            await proc.communicate()

            return (
                f"Execution stopped: exceeded the "
                f"{TIMEOUT_SECONDS}s timeout. "
                "Check for an infinite loop."
            )

        return _format_output(
            stdout,
            stderr,
            prefix="[local fallback: Docker unavailable]\n",
        )


@mcp.tool()
async def run_python(
    code: str = Field(
        description="Complete Python code. Use print() to show results."
    ),
) -> str:

    """Execute Python code in Docker, with local fallback if Docker is unavailable."""

    docker_exe = _resolve_docker_executable()

    # Docker executable not found
    if not docker_exe:
        return await _run_locally(code)

    # Attempt Docker execution
    docker_ok, output = await _run_in_docker(
        code,
        docker_exe,
    )

    # Fallback only if Docker daemon/executable is unavailable
    if not docker_ok:
        return await _run_locally(code)

    return output


if __name__ == "__main__":
    mcp.run()
