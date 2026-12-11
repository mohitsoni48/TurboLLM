package dev.turbollm.sdk.testing

import org.junit.Assert.assertTrue

/** Asserts [value] is a [T] and returns it, so the test can read what only a [T] has. */
internal inline fun <reified T> assertIs(value: Any?): T {
    assertTrue("expected ${T::class.simpleName} but was $value", value is T)
    return value as T
}