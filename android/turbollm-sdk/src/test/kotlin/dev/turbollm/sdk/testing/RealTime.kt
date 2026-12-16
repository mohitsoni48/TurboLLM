package dev.turbollm.sdk.testing

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

private const val POLL_MILLIS = 10L

/** Shorter than every enclosing `runTest` timeout, so a slow wait fails as the wait, not as the test. */
internal const val GIVE_UP_MILLIS = 5_000L

/**
 * Runs [block] and fails with [what] if it takes longer than [limitMillis] of real time. Teardowns use it
 * too, so a shutdown that hangs fails with a message instead of stalling the build.
 */
internal suspend fun <T> within(what: String = "the wait", limitMillis: Long = GIVE_UP_MILLIS, block: suspend () -> T): T =
    try {
        withTimeout(limitMillis) { block() }
    } catch (timedOut: TimeoutCancellationException) {
        throw AssertionError("$what did not finish within $limitMillis ms", timedOut)
    }

/**
 * Waits until [condition] holds, in real time and off the test dispatcher. The Rust manager answers on its own
 * threads, so the virtual clock of `runTest` can neither wait for it nor time it out.
 */
internal suspend fun awaitInRealTime(timeoutMillis: Long = GIVE_UP_MILLIS, condition: () -> Boolean) =
    withContext(Dispatchers.Default) {
        within("the awaited condition", timeoutMillis) {
            while (!condition()) delay(POLL_MILLIS)
        }
    }

/** Lets the manager's threads run for [millis] before a test asserts that something did NOT happen. */
internal suspend fun settleInRealTime(millis: Long = 200) = withContext(Dispatchers.Default) { delay(millis) }
