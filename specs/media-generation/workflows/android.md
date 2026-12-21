# Media generation workflows · android

How the workflows sub-feature maps onto the Android app. The phone's daemon has no ComfyUI and forwards jobs to a linked desktop TurboLLM, the media host (MGEN-A-001). Workflows, their models and the active choice live on the media host, so the phone shows them and uses them but does not change them. All other behaviour is in `common.md`.

Scope: what the phone's Settings > Media generation > Workflows shows; which workflows and fields the phone's clients use.

Not in scope: importing workflow files on the phone, downloading or removing models from the phone, changing the media host's workflows or active workflows from the phone (owner decision: the phone is read-only, MGWF-C-070).

Owns: nothing beyond the requirements below.

Approved by: (pending owner review)

- **MGWF-A-001** Overrides: MGWF-C-020, MGWF-C-031, MGWF-C-040, MGWF-C-047, MGWF-C-048, MGWF-C-050. Owner decision: the phone shows the media host's workflows read-only and cannot change the host's active workflow. Given the phone's backend is a linked TurboLLM, When the user opens Settings > Media generation > `string:mgwf.settings.title`, Then it shows `string:mgwf.managed_on_host` naming the media host's machine, and the host's four modes with their active workflow, version and readiness from the host's capabilities read (MGWF-C-060), with no import, edit, delete, choose, download or remove control.
  - **MGWF-A-001.1** `MGWF-C-108` The phone's Workflows section lists the media host's active workflow and readiness for each mode and names the host's machine.
  - **MGWF-A-001.2** `MGWF-C-108` The phone's Workflows section offers no import, edit, delete, choose, download or remove control.
  - **MGWF-A-001.3** `MGWF-C-108` After the active workflow changes on the media host, the phone shows the new one once the link is up, without reopening the screen.
- **MGWF-A-002** Jobs from the phone are resolved by the media host. Given a job forwarded from the phone (MGEN-C-005), When it is submitted with or without a workflow ID, Then the media host resolves it against its own workflows (MGWF-C-106), and a refusal reaches the phone with the same fields and rules.
  - **MGWF-A-002.1** `MGWF-C-106` A forwarded job with a width above the host workflow's maximum is refused on the phone naming width with `string:mgwf.rule.out_of_workflow_range`.
  - **MGWF-A-002.2** `MGWF-C-106` A forwarded job naming no workflow records the host's active workflow name and version.
