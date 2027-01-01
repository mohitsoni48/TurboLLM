const THINK_BLOCK = /<think>[\s\S]*?<\/think>/gi

/** A reply's text as the reader sees it: its content without `<think>` blocks, which are reasoning, judged as the
 *  daemon judges a reply with no answer (CHEF-C-098, vectors rn-002 and rn-010). */
export function visibleReplyText(content: string): string {
  return content.replace(THINK_BLOCK, '')
}
