"""Control a managed start's wire writes and restartable readback."""

import asyncio


class StartChecksChanged(Exception):
    """A pause or resume invalidated checks preceding an unsent write."""


class StartConfirmation(asyncio.Event):
    """A permanent stop signal with a separate, reversible pause."""

    def __init__(self) -> None:
        super().__init__()
        self.wire = asyncio.Lock()
        # An out-of-band Pause or Resume owns the command lease only from
        # its final transport check until the write returns.
        self.control_idle = asyncio.Event()
        self.control_idle.set()
        self.transmitted = False
        self.paused = False
        self.revision = 0
        self.changed = asyncio.Event()

    def _change(self) -> None:
        self.revision += 1
        self.changed.set()
        self.changed = asyncio.Event()

    def pause(self) -> None:
        """Suspend readback and invalidate checks made before this pause."""
        self.paused = True
        self._change()

    def resume(self) -> None:
        """Allow readback to start again after the resume was sent."""
        self.paused = False
        self._change()
