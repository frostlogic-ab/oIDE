## [2026-12-23] build | spannercg: connect to Cloud Spanner from oIDE

A team's shared graph no longer needs a terminal. The status of spannercg offers **Connect to Cloud Spanner** beside **Use local Spanner Omni**:
settings for project, instance and registry database, the Google sign-in through the person's own `gcloud` after a question, and errors
that say what to do and which role is missing. oIDE never touches a Google credential, and takes tokens and account names out of error text.

Connecting publishes nothing. A project that the team published already is read at once and never indexed or synced. Any other
one has **Publish to Cloud Spanner**, with a question that names the instance and what is uploaded; the text of files is not.
Changing between local and Cloud asks first and keeps both databases, and the local index goes on working meanwhile.

Found on the way: `spannercg connect` 0.1.19 cannot work on Windows, because it does not find `gcloud.cmd`
([recording](../raw/spannercg/cloud/connect-gcloud-cmd-with-account.txt)). oIDE then saves the connection itself, once `spannercg repos` can read the instance.
[ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), fifth amendment.

Tried by hand with the real 0.1.19 on Windows 11: `connect`, `repos`, `sync` and `index` for a made-up instance without a sign-in, and that `gcloud` starts with
the environment of a host process. **Not tried: a real instance**, so neither a real sign-in, publishing nor `spannercg_list_repos` against Cloud Spanner.

For every extension: a status button's command can answer `{ openSettings: true, message }`.

No new telemetry: `builtin_extension_status` counts how it ends, and the names of a project or instance may not be sent.

Pages: [extensions](../pages/extensions.md), [security](../pages/security.md).
