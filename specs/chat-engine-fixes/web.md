# Chat engine fixes · web

How the chat engine fixes reach the browser: the desktop web UI served by the local daemon, and the same UI opened over remote or LAN access. All behaviour is in `common.md`; this file adds nothing of its own. The page keeps showing a refused forced send's text from the refusal's reason, as before (CHEF-C-011.7), and toasts the parent's reason for a refused forced Regenerate or Save & Resend (CHEF-C-011.8); a reply that ends with no answer shows `string:chef.reply.empty` and a reply whose turn made an extra pass shows the earlier round's figures, or the extra pass's when that round reported none (CHEF-C-098, CHEF-C-099); the page's Stop control is unchanged, and its Stop now also closes the engine request in the daemon (CHEF-C-094); the Workflows section and the Downloads panel take configuration access from the credential read (CHEF-C-091); reply text (including a channel reply's text after its reasoning, CHEF-C-032) and availability reach the page as `common.md` says.

Scope: the browser side of CHEF-C-011, CHEF-C-031, CHEF-C-032, CHEF-C-054, CHEF-C-081, CHEF-C-082, CHEF-C-091, CHEF-C-094, CHEF-C-098 and CHEF-C-099.

Not in scope: any new screen or control, and any string other than `string:chef.reply.empty`; any difference between desktop and remote browsers beyond the credential each holds (there is none).

Owns: nothing beyond `common.md`.

Approved by: (pending owner review)
