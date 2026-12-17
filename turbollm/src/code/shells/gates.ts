/** Windows: what a command waits behind until its job exists (see exec below). Exported for its test. bash's `read`
 *  takes an exported TMOUT for its timeout when it is given no -t (CIS hardening sets TMOUT=900), and a plain `read`
 *  then let the command start TMOUT seconds in, untied. So the gate's read has a -t of a day, which keeps TMOUT out of
 *  it in every bash (3.2, macOS's, on), TMOUT readonly or not, and is never reached: the line is written within 2 s of
 *  the spawn (TIE_WAIT_MS in util/tether.ts), and the daemon's death gives the read EOF. Reading again after a timeout
 *  would not do under bash 3.2, whose timed-out read returns 1, as at EOF; nor would `TMOUT= read` where TMOUT is
 *  readonly (a BASH_ENV can make it so): the assignment fails and the read still times out. The command keeps TMOUT.
 *  A shellPath set to a shell whose read has no -t (dash) gets the plain read after it, which waits there (dash's read
 *  takes no TMOUT); its "Illegal option -t" goes to /dev/null, not into the command's output. At EOF the plain read
 *  returns at once too. */
export const TIE_GATE = 'IFS= read -t 86400 -r _ 2>/dev/null || IFS= read -r _; exec </dev/null; '
