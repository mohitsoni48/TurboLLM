package dev.turbollm.sdk.testing

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

private const val POLL_MILLIS = 10L
private const val GIVE_UP_MILLIS = 10_000L

/**
 * Waits until [condition] holds, in real time and off the test dispatcher. The Rust manager answers on its own
 * threads, so the virtual clock of `runTest` can neither wait for it nor time it out.
 */
internal suspend fun awaitInRealTime(timeoutMillis: Long = GIVE_UP_MILLIS, condition: () -> Boolean) =
    withContext(Dispatchers.Default) {
        withTimeout(timeoutMillis) {
            while (!condition()) delay(POLL_MILLIS)
        }
    }

/** Lets the manager's threads run for [millis] before a test asserts that something did NOT happen. */
internal suspend fun settleInRealTime(millis: Long = 200) = withContext(Dispatchers.Default) { delay(millis) }
