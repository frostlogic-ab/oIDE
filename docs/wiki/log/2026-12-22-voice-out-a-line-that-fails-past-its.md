## [2026-12-22] build | Voice out: a line that fails past its first sentence ends in the window

A spoken line that failed after its first sentence never left `VoiceOutService.playing`: voice out counted as speaking
until the next stop, announcements were skipped, and that stop tracked the line again. Main now sends a new
`voiceOut.event` kind, `end { id }`; the window answers `voiceOut.played` once it has played what it got. The line still
counts as speaking until then, so a barge-in silences it, and it is tracked once, as `failed`
([voice-out](../pages/voice-out.md#when-a-line-fails)).
