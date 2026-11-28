package dev.turbollm.sdk.testing

import dev.turbollm.core.consumeStaleLoad
import java.io.File
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

private const val JOURNAL_FOLDER = ".turbollm-sdk"
private const val JOURNAL_FILE = "loading.json"

private fun journalOf(modelRoot: File) = File(File(modelRoot, JOURNAL_FOLDER), JOURNAL_FILE)

/** Leaves the record a process that died during a load of [model] leaves, in the format the Kotlin SDK wrote. */
internal fun leaveLoadRecord(modelRoot: File, model: File) {
    val journal = journalOf(modelRoot)
    checkNotNull(journal.parentFile).mkdirs()
    val record = buildJsonObject {
        put("path", JsonPrimitive(model.absolutePath))
        put("owner", JsonPrimitive("a-process-that-ended"))
    }
    journal.writeText(record.toString())
}

/** What the next process would be told about an interrupted load, once; the core's own reader. */
internal fun consumeLoadRecord(modelRoot: File): String? = consumeStaleLoad(journalOf(modelRoot).path)
