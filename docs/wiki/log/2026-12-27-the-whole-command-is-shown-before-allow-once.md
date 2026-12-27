## [2026-12-27] build | The whole command is shown before Allow once

A tile cut a command to one line beside Allow once, and Y on the Line allowed what its tooltip cut to four lines, so a
person could allow something they had not seen. Now a tile wraps the text over four lines and offers Show all instead of
Allow once and Always while it is still cut off, and Y first shows all of it: on the tile, or on the Line in a dialog,
since a tooltip can be neither scrolled nor focused. What was seen is kept by request id. Tools without words of their
own show their whole input there too, as on the Line's answer cards. No new telemetry: `permission_answered` already says
how people answer. See [screen-wall](../pages/screen-wall.md#nothing-is-allowed-unseen).
