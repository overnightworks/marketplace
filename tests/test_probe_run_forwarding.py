from __future__ import annotations

import contextlib
import socket
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import NamedTuple

import pytest

from hook_fixtures import wait_for
from probe_run_fixtures import Stack, end_probe_run, free_port, start_stack_under_probe_run

# Two servers on a loopback address and one on every address, each answering with the address its
# client came from, as the stack of a probe does; the wildcard port also has a datagram echo on every
# address. No echo sits on a named port number, which pasta binds in the namespace itself.
SERVES_ON_LOOPBACK_AND_ON_EVERY_ADDRESS = """
import selectors, socket, sys
from pathlib import Path

ready = Path(sys.argv[1])
first_port, second_port, wildcard_port = [int(argument) for argument in sys.argv[2:]]
selector = selectors.DefaultSelector()
for address, port in (("127.0.0.1", first_port), ("127.0.0.1", second_port), ("0.0.0.0", wildcard_port)):
    selector.register(socket.create_server((address, port)), selectors.EVENT_READ)
echo = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
echo.bind(("0.0.0.0", wildcard_port))
selector.register(echo, selectors.EVENT_READ)
ready.touch()
while True:
    for key, _ in selector.select():
        if key.fileobj.type == socket.SOCK_DGRAM:
            data, peer = key.fileobj.recvfrom(64)
            key.fileobj.sendto(b"ok", peer)
            continue
        connection, (client, _) = key.fileobj.accept()
        with connection:
            connection.recv(4)
            connection.sendall(b"ok from " + client.encode())
"""

# What each case of the serving stack names with -p, from its two loopback ports.
NO_PORT_NAMED = "no-port-named"
PORTS_NAMED: dict[str, Callable[[int, int], tuple[int, ...]]] = {
    "one-port-named": lambda first, second: (first,),
    "two-ports-named-the-first-twice": lambda first, second: (first, second, first),
}
# Longer than the second pasta waits between its scans of the namespace's listening ports.
PASTA_RESCAN_SECONDS = 3


class ServingStack(NamedTuple):
    loopback_ports: tuple[int, int]
    wildcard_port: int
    named_ports: frozenset[int]


def host_address_beyond_loopback() -> str:
    """The address the host's route to the outside uses; a connected UDP socket sends nothing."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))
        except OSError:
            pytest.skip("the host has no address beyond loopback")
        return probe.getsockname()[0]


def ask(address: str, port: int) -> str | None:
    """What a host client gets from the server at address:port, or None when it is not reached."""
    try:
        with socket.create_connection((address, port), timeout=5) as connection:
            connection.sendall(b"ping")
            return connection.recv(64).decode()
    except OSError:
        return None


def ask_by_datagram(address: str, port: int) -> str | None:
    """What a host client gets from the datagram echo at address:port, or None when it is not reached."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as client:
        client.settimeout(0.2)
        try:
            client.connect((address, port))
            client.send(b"ping")
            return client.recv(64).decode()
        except OSError:
            return None


@pytest.fixture
def serving_stack(real_machine: dict[str, str], tmp_path: Path, request: pytest.FixtureRequest) -> Iterator[ServingStack]:
    """A stack that serves on two loopback ports and a wildcard port; request.param says what -p names."""
    first, second, wildcard = free_port(), free_port(), free_port()
    forwarded_ports = () if request.param == NO_PORT_NAMED else PORTS_NAMED[request.param](first, second)
    server = tmp_path / "server.py"
    server.write_text(SERVES_ON_LOOPBACK_AND_ON_EVERY_ADDRESS)
    stack = Stack(tmp_path, f"#!/bin/sh\nexec python3 {server} {{ready}} {first} {second} {wildcard}\n")
    probe = start_stack_under_probe_run(real_machine, stack, forwarded_ports=forwarded_ports)
    try:
        yield ServingStack((first, second), wildcard, frozenset(forwarded_ports))
    finally:
        end_probe_run(probe)


def served_but_not_named(address: str, stack: ServingStack) -> list[str]:
    """The listeners of the stack that no -p names and that a host client reaches at address."""
    unnamed_tcp = [port for port in (*stack.loopback_ports, stack.wildcard_port) if port not in stack.named_ports]
    reached = [f"tcp {port}" for port in unnamed_tcp if ask(address, port) is not None]
    return reached + ([f"udp {stack.wildcard_port}"] if ask_by_datagram(address, stack.wildcard_port) else [])


@pytest.mark.parametrize("serving_stack", PORTS_NAMED, indirect=True)
def test_every_named_loopback_listener_answers_a_host_loopback_client_that_it_sees_as_loopback(serving_stack: ServingStack):
    answers = {port: ask("127.0.0.1", port) for port in serving_stack.named_ports}

    assert answers == {port: "ok from 127.0.0.1" for port in serving_stack.named_ports}


@pytest.mark.parametrize("serving_stack", PORTS_NAMED, indirect=True)
def test_a_named_loopback_listener_is_refused_on_the_hosts_other_address(serving_stack: ServingStack):
    other_address = host_address_beyond_loopback()

    assert [port for port in serving_stack.named_ports if ask(other_address, port) is not None] == []


@pytest.mark.parametrize("serving_stack", [NO_PORT_NAMED, *PORTS_NAMED], indirect=True)
@pytest.mark.parametrize("address", ["loopback", "beyond-loopback"])
def test_no_listener_or_datagram_echo_beyond_the_named_tcp_ports_is_reached_from_the_host(serving_stack: ServingStack, address: str):
    host_address = "127.0.0.1" if address == "loopback" else host_address_beyond_loopback()

    # The pass is the wait running out: it ends early only once an unnamed listener is reached.
    with contextlib.suppress(AssertionError):
        wait_for(lambda: served_but_not_named(host_address, serving_stack), "an unnamed listener", PASTA_RESCAN_SECONDS)

    assert served_but_not_named(host_address, serving_stack) == []
