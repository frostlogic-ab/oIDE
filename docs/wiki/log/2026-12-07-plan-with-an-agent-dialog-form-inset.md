## [2026-12-07] build | Plan with an agent dialog: form inset

The board's Plan with an agent… dialog is a `position="top"` `Dialog`, whose body has no padding, so
the Goal field, its hint and the Context row sat flush against the dialog edge. The form now brings
its own `px-5 pt-4 pb-5`, lining up with the description and footer buttons like the other top
dialogs. [design-system](../pages/design-system.md) now says a top dialog's content brings its own inset.
