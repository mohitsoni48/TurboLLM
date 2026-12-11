package dev.turbollm.sdk

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.turbollm.sdk.api.ChatCompletionRequest
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.ChatRole
import dev.turbollm.sdk.api.MessageContent
import java.io.File
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Greedy outputs of the SDK's public API on a tiny GGUF, for comparing the Kotlin engine layer with the Rust one
 * (plan P-7). It uses only [TurboLLM]'s public API, so it compiles against both builds unchanged.
 *
 * Record mode (instrumentation argument `turbollmRecordGoldens=true`) writes `greedy-goldens.json` to the app's
 * external files dir; compare mode reads the same file from the test assets and asserts identical text.
 * Arguments: `turbollmTestGguf` is the model path.
 */
@RunWith(AndroidJUnit4::class)
class GreedyGoldensTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    @After
    fun closeTheCore() {
        TurboLLM.currentOrNull()?.close()
    }

    @Test(timeout = TEST_TIMEOUT_MS)
    fun greedyOutputsMatchTheRecordedGoldens() = runBlocking {
        val recording = InstrumentationRegistry.getArguments().getString(RECORD_ARGUMENT) == "true"
        val goldens = if (recording) null else readRecordedGoldens()
        val actual = generateForEveryPrompt()

        if (recording) writeGoldens(actual) else assertEquals(goldens, actual)
    }

    private fun readRecordedGoldens(): Map<String, String> {
        val json = instrumentation.context.assets.open(GOLDENS_ASSET).use { JSONObject(it.reader().readText()) }
        if (!json.optBoolean(RECORDED_KEY, false)) fail("goldens not recorded yet (plan Z-1)")
        val outputs = json.getJSONObject(OUTPUTS_KEY)
        return outputs.keys().asSequence().associateWith(outputs::getString)
    }

    private fun writeGoldens(outputs: Map<String, String>) {
        val json = JSONObject().put(RECORDED_KEY, true).put(OUTPUTS_KEY, JSONObject(outputs))
        val target = File(checkNotNull(context.getExternalFilesDir(null)), GOLDENS_ASSET)
        target.writeText(json.toString(2))
    }

    private suspend fun generateForEveryPrompt(): Map<String, String> {
        val core = TurboLLM.getOrCreate(context, config())
        val model = core.load(ModelRef.File(testModelPath()), LoadOptions(contextSize = CONTEXT_SIZE))
        return PROMPTS.associateWith { prompt ->
            core.chat(greedyRequest(model.id, prompt)).choices.single().message.content
        }
    }

    private fun greedyRequest(modelId: String, prompt: String) = ChatCompletionRequest(
        model = modelId,
        messages = listOf(ChatMessage(ChatRole.USER, MessageContent.Text(prompt))),
        temperature = 0f,
        seed = SEED,
        maxTokens = MAX_TOKENS,
    )

    private fun config() = TurboLLMConfig(
        modelRoot = File(context.filesDir, "turbollm-goldens"),
        allowLoadByPath = true,
    )

    private fun testModelPath(): String =
        checkNotNull(InstrumentationRegistry.getArguments().getString("turbollmTestGguf")) {
            "Pass the GGUF path as the instrumentation argument turbollmTestGguf."
        }

    private companion object {
        const val TEST_TIMEOUT_MS = 600_000L
        const val RECORD_ARGUMENT = "turbollmRecordGoldens"
        const val GOLDENS_ASSET = "greedy-goldens.json"
        const val RECORDED_KEY = "recorded"
        const val OUTPUTS_KEY = "outputs"
        const val CONTEXT_SIZE = 1024
        const val SEED = 42L
        const val MAX_TOKENS = 48
        val PROMPTS = listOf(
            "Reply with the single word: yes.",
            "Count from one to ten in words.",
            "Name three colors of the rainbow.",
        )
    }
}
