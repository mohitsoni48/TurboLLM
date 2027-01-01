// `value:mgch.tool.shown_note` (MGCH-C-008, MGCH-C-101): tells the model its media are already shown to the user, so it
// does not write them into its reply as a markdown image or link (MGCH-C-095). Model-facing, not localised.
export const SHOWN_NOTE = 'The media is already shown to the user in the chat. Do not embed it as an image or link to it; refer to it in words.'
