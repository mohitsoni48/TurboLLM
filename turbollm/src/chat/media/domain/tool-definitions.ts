// The JSON schemas of the two generate tools (MGCH-C-001.1, MGCH-C-101): the panel's fields, `prompt` required,
// `length_s` on generate_video only. Each description ends with the shown note (MGCH-C-008.1).
import { SHOWN_NOTE } from './shown-note'
import { GENERATE_VIDEO, type GenerateToolName } from './tool-names'

export interface GenerateToolDefinition {
  name: GenerateToolName
  description: string
  parameters: { type: 'object'; properties: Record<string, Record<string, unknown>>; required: string[] }
}

const COMMON_FIELDS: Record<string, Record<string, unknown>> = {
  prompt: { type: 'string', description: 'What to generate, described in full.' },
  size: { type: 'string', description: 'Width and height as "<width>x<height>" (for example "1024x768"), or a size preset name of the workflow.' },
  negative_prompt: { type: 'string', description: 'What the result should not show.' },
  seed: { type: 'integer', description: 'Seed for a repeatable result; leave out for a random one.' },
  steps: { type: 'integer', description: 'Sampling steps; leave out for the workflow default.' },
  workflow: { type: 'string', description: 'ID of the workflow to run; leave out for the default.' },
  input_image: {
    type: 'string',
    description: 'Reference of an image in this chat to start from (an attachment:<id> or media:<id> reference the chat named).',
  },
}

const VIDEO_FIELDS: Record<string, Record<string, unknown>> = {
  length_s: { type: 'number', description: 'Length of the video in seconds.' },
}

const DESCRIPTIONS: Record<GenerateToolName, string> = {
  generate_image:
    'Generate an image from a text prompt, or edit an image of this chat when input_image is given. The user sees the result in the chat; the tool result says what was made. ' +
    SHOWN_NOTE,
  generate_video:
    'Generate a short video from a text prompt, or animate an image of this chat when input_image is given. The user sees the result in the chat; the tool result says what was made. ' +
    SHOWN_NOTE,
}

export function generateToolDefinition(name: GenerateToolName): GenerateToolDefinition {
  const properties = name === GENERATE_VIDEO ? { ...COMMON_FIELDS, ...VIDEO_FIELDS } : { ...COMMON_FIELDS }
  return { name, description: DESCRIPTIONS[name], parameters: { type: 'object', properties, required: ['prompt'] } }
}
