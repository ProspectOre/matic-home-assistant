"""Cancellation ownership at the pinned grpclib transport boundary."""

import asyncio

import pytest
from grpclib.const import Cardinality
from grpclib.exceptions import StreamTerminatedError
from grpclib.metadata import Deadline

from custom_components.matic_robot.client.transport import PinnedChannel


@pytest.fixture
async def channel():
    async with PinnedChannel(
        "192.0.2.1",
        16320,
        ssl=None,
        expected_hostname=None,
        expected_serial=None,
        expected_fingerprint=None,
        keepalive_seconds=60.0,
    ) as pinned:
        yield pinned


def stream(channel, deadline=None):
    return channel.request(
        "/hermes.Test/Read", Cardinality.UNARY_UNARY, bytes, bytes, deadline=deadline
    )


async def test_synchronous_stream_close_does_not_cancel_the_next_await(channel):
    async def read():
        async with stream(channel) as rpc:
            with pytest.raises(StreamTerminatedError):
                with rpc._wrapper, rpc._wrapper:
                    rpc._wrapper.cancel(StreamTerminatedError("closed"))
        await asyncio.sleep(0)
        assert asyncio.current_task().cancelling() == 0

    await asyncio.create_task(read())


async def test_external_cancel_wins_when_a_stream_closes_in_the_same_tick(channel):
    ready = asyncio.get_running_loop().create_future()

    async def read():
        async with stream(channel) as rpc:
            with rpc._wrapper:
                ready.set_result(rpc)
                await asyncio.Event().wait()

    task = asyncio.create_task(read())
    rpc = await ready
    rpc._wrapper.cancel(StreamTerminatedError("closed"))
    task.cancel("external")
    with pytest.raises(asyncio.CancelledError):
        await task
    assert task.cancelling() == 1


async def test_real_stream_deadline_does_not_leak_cancellation(channel):
    async def read():
        async with stream(channel, Deadline.from_timeout(0.01)) as rpc:
            with pytest.raises(TimeoutError, match="Deadline exceeded"):
                with rpc._wrapper:
                    await asyncio.Event().wait()
        await asyncio.sleep(0)
        assert asyncio.current_task().cancelling() == 0

    async with asyncio.timeout(2):
        await asyncio.create_task(read())


async def test_expiring_outer_deadline_wins_over_concurrent_stream_close(channel):
    async def read():
        async with stream(channel) as rpc:
            with pytest.raises(TimeoutError):
                async with asyncio.timeout(0):
                    with rpc._wrapper:
                        asyncio.get_running_loop().call_soon(
                            rpc._wrapper.cancel, StreamTerminatedError("closed")
                        )
                        await asyncio.Event().wait()
        assert asyncio.current_task().cancelling() == 0
        await asyncio.sleep(0)

    await asyncio.create_task(read())


async def test_synchronous_close_preserves_an_armed_external_cancel(channel):
    async def read():
        async with stream(channel) as rpc:
            with rpc._wrapper:
                rpc._wrapper.cancel(StreamTerminatedError("closed"))
                asyncio.current_task().cancel()
        pytest.fail("External cancellation must leave the stream context")

    task = asyncio.create_task(read())
    with pytest.raises(asyncio.CancelledError):
        await task
    assert task.cancelling() == 1


async def test_external_cancel_without_a_stream_error_is_unchanged(channel):
    ready = asyncio.Event()

    async def read():
        async with stream(channel) as rpc:
            with rpc._wrapper:
                ready.set()
                await asyncio.Event().wait()

    task = asyncio.create_task(read())
    await ready.wait()
    task.cancel("stop")
    with pytest.raises(asyncio.CancelledError, match="stop"):
        await task
    assert task.cancelling() == 1


async def test_one_task_survives_successive_stream_endings(channel):
    """Adapted from d01's test in #731."""

    async def read():
        current = asyncio.current_task()
        async with stream(channel) as rpc:
            with rpc._wrapper:
                with rpc._wrapper:
                    assert current in rpc._wrapper._tasks
                # Leaving the inner scope must not hide the task from a close.
                assert current in rpc._wrapper._tasks
            assert current not in rpc._wrapper._tasks
            with pytest.raises(StreamTerminatedError, match="nested reset"):
                with rpc._wrapper, rpc._wrapper:
                    rpc._wrapper.cancel(StreamTerminatedError("nested reset"))
            assert current.cancelling() == 0
            await asyncio.sleep(0)

        async with stream(channel) as rpc:
            with pytest.raises((TimeoutError, StreamTerminatedError)):
                async with asyncio.timeout(0):
                    with rpc._wrapper:
                        asyncio.get_running_loop().call_soon(
                            rpc._wrapper.cancel, StreamTerminatedError("timeout race")
                        )
                        await asyncio.Event().wait()
            assert current.cancelling() == 0
            await asyncio.sleep(0)

        async with stream(channel, Deadline.from_timeout(0.02)) as rpc:
            with pytest.raises(TimeoutError, match="Deadline exceeded"):
                with rpc._wrapper:
                    await asyncio.Event().wait()
            assert current.cancelling() == 0
            await asyncio.sleep(0)

    async with asyncio.timeout(2):
        await asyncio.create_task(read())
