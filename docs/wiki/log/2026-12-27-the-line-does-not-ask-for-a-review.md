## [2026-12-27] build | The Line does not ask for a review of work oIDE lands itself

In a project that lands as pull requests or through the merge queue, the Line counted Verified work as "ready for review"
and as finished work that waited for the person. Such work is now left out of the cards, "N agents wait for you in another
way" and the waiting time, and its row says "lands on its own"
([the Line › Work oIDE lands on its own](../pages/screen-wall.md#work-oide-lands-on-its-own)). It still counts as waiting
when it needs a person or conflicts, when its pull request was not opened, failed CI or cannot merge, and when the merge
queue holds or passed it over: the setting alone would hide work that is stuck. Manual projects are unchanged. No telemetry change: `wall_line_answered` still counts
the cards that are left.
