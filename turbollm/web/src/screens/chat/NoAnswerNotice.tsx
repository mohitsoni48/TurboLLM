import { useMgenText } from '../../media/mgen-strings'

/** What a reply the daemon marked as ending with no answer (`stats.noAnswer`) shows where its text would be, as plain
 *  reply text in the reply's own style (CHEF-C-098, CHEF-C-115). The text is the string key's, never the stored reply. */
export function NoAnswerNotice() {
  const text = useMgenText()
  return (
    <div data-testid="chat.reply.text" className="prose-tllm text-[15px] leading-[1.7] text-ink">
      {text('chef.reply.empty')}
    </div>
  )
}
