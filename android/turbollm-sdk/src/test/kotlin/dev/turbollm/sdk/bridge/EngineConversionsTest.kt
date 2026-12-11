package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreBackend
import dev.turbollm.core.CoreChatMessage
import dev.turbollm.core.CoreChatRole
import dev.turbollm.core.CoreEngineDescriptor
import dev.turbollm.core.CoreEngineEvent
import dev.turbollm.core.CoreEngineInfo
import dev.turbollm.core.CoreEngineKind
import dev.turbollm.core.CoreEngineState
import dev.turbollm.core.CoreFailure
import dev.turbollm.core.CoreFailureCode
import dev.turbollm.core.CoreFinishReason
import dev.turbollm.core.CoreLoadedModel
import dev.turbollm.core.CoreMessageContent
import dev.turbollm.core.CoreModelFormat
import dev.turbollm.core.CoreModelRefKind
import dev.turbollm.sdk.Backend
import dev.turbollm.sdk.EngineAvailability
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineInfo
import dev.turbollm.sdk.EngineKind
import dev.turbollm.sdk.EngineState
import dev.turbollm.sdk.FinishReason
import dev.turbollm.sdk.LoadedModel
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.ModelRef
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.ChatRole
import dev.turbollm.sdk.api.ContentPart
import dev.turbollm.sdk.api.MessageContent
import dev.turbollm.sdk.api.TurboLLMException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class EngineConversionsTest {

    private val coreModel = CoreLoadedModel(
        id = "m", path = "/models/m.gguf", format = CoreModelFormat.GGUF, engineKind = CoreEngineKind.LLAMA_CPP,
        engineId = "llama.cpp-cpu", contextSize = 2048, trainedContext = 8192, backend = CoreBackend.CPU,
        notes = listOf("a note"),
    )

    private fun failed(code: CoreFailureCode, detail: String = "boom") = CoreEngineState.Failed(
        CoreModelRefKind.INSTALLED, "m", CoreFailure(code, detail, null, null, null, null),
    )

    @Test
    fun modelFormatMapsBothWays() {
        assertEquals(CoreModelFormat.GGUF, ModelFormat.GGUF.toCore())
        assertEquals(CoreModelFormat.LITERTLM, ModelFormat.LITERTLM.toCore())
        ModelFormat.entries.forEach { assertEquals(it, it.toCore().toPublic()) }
        CoreModelFormat.entries.forEach { assertEquals(it, it.toPublic().toCore()) }
    }

    @Test
    fun engineKindMapsBothWays() {
        assertEquals(CoreEngineKind.LLAMA_CPP, EngineKind.LLAMA_CPP.toCore())
        assertEquals(CoreEngineKind.LITERT_LM, EngineKind.LITERT_LM.toCore())
        EngineKind.entries.forEach { assertEquals(it, it.toCore().toPublic()) }
        CoreEngineKind.entries.forEach { assertEquals(it, it.toPublic().toCore()) }
    }

    @Test
    fun backendMapsBothWays() {
        assertEquals(CoreBackend.AUTO, Backend.AUTO.toCore())
        assertEquals(CoreBackend.CPU, Backend.CPU.toCore())
        assertEquals(CoreBackend.GPU, Backend.GPU.toCore())
        Backend.entries.forEach { assertEquals(it, it.toCore().toPublic()) }
        CoreBackend.entries.forEach { assertEquals(it, it.toPublic().toCore()) }
    }

    @Test
    fun finishReasonMapsFromCoreAndCancelledHasNoCoreEquivalent() {
        assertEquals(FinishReason.STOP, CoreFinishReason.STOP.toPublic())
        assertEquals(FinishReason.LENGTH, CoreFinishReason.LENGTH.toPublic())
        assertEquals(CoreFinishReason.STOP, FinishReason.STOP.toCoreOrNull())
        assertEquals(CoreFinishReason.LENGTH, FinishReason.LENGTH.toCoreOrNull())
        assertNull(FinishReason.CANCELLED.toCoreOrNull())
    }

    @Test
    fun modelRefMapsBothWays() {
        val installed = ModelRef.Installed("m")
        val file = ModelRef.File("/x/y.gguf")

        assertEquals(CoreModelRefKind.INSTALLED to "m", installed.toCore())
        assertEquals(CoreModelRefKind.FILE to "/x/y.gguf", file.toCore())
        assertEquals(installed, modelRefOf(CoreModelRefKind.INSTALLED, "m"))
        assertEquals(file, modelRefOf(CoreModelRefKind.FILE, "/x/y.gguf"))
    }

    @Test
    fun loadedModelMapsFromCore() {
        val expected = LoadedModel(
            id = "m", path = "/models/m.gguf", format = ModelFormat.GGUF, engine = EngineKind.LLAMA_CPP,
            contextSize = 2048, backend = Backend.CPU, notes = listOf("a note"), engineId = EngineId("llama.cpp-cpu"),
        )

        assertEquals(expected, coreModel.toPublic())
    }

    @Test
    fun anAvailableEngineMapsWithItsFormatsAndBackends() {
        val core = CoreEngineInfo(
            CoreEngineDescriptor(
                "litert-lm", "LiteRT-LM", CoreEngineKind.LITERT_LM,
                listOf(CoreModelFormat.LITERTLM), listOf(CoreBackend.GPU, CoreBackend.CPU),
            ),
            unavailableReason = null,
        )

        assertEquals(
            EngineInfo(
                EngineId.LITERT_LM, "LiteRT-LM", EngineKind.LITERT_LM,
                setOf(ModelFormat.LITERTLM), setOf(Backend.GPU, Backend.CPU), EngineAvailability.Available,
            ),
            core.toPublic(),
        )
    }

    @Test
    fun anUnavailableEngineKeepsItsReason() {
        val core = CoreEngineInfo(
            CoreEngineDescriptor(
                "llama.cpp-cpu", "llama.cpp (CPU)", CoreEngineKind.LLAMA_CPP,
                listOf(CoreModelFormat.GGUF), listOf(CoreBackend.CPU),
            ),
            unavailableReason = "No library for this CPU.",
        )

        assertEquals(EngineAvailability.Unavailable("No library for this CPU."), core.toPublic().availability)
    }

    @Test
    fun chatMessagesMapTextAndTheTextPartsOfAPartsMessage() {
        val text = ChatMessage(ChatRole.SYSTEM, MessageContent.Text("be brief"))
        val parts = ChatMessage(
            ChatRole.USER,
            MessageContent.Parts(listOf(ContentPart.Text("a"), ContentPart.Unsupported("image_url"), ContentPart.Text("b"))),
        )

        assertEquals(CoreChatMessage(CoreChatRole.SYSTEM, CoreMessageContent.Text("be brief")), text.toCore())
        assertEquals(CoreChatMessage(CoreChatRole.USER, CoreMessageContent.Parts(listOf("a", "b"))), parts.toCore())
        assertEquals(CoreChatRole.ASSISTANT, ChatMessage(ChatRole.ASSISTANT, MessageContent.Text("")).toCore().role)
    }

    @Test
    fun idleReadyAndLoadingStatesMap() {
        assertEquals(EngineState.Idle, CoreEngineState.Idle.toPublic())
        assertEquals(
            EngineState.Loading(ModelRef.File("/x.gguf")),
            CoreEngineState.Loading(CoreModelRefKind.FILE, "/x.gguf", busy = true, queued = 3).toPublic(),
        )
        assertEquals(
            EngineState.Ready(coreModel.toPublic(), busy = true, queued = 2),
            CoreEngineState.Ready(coreModel, busy = true, queued = 2).toPublic(),
        )
    }

    @Test
    fun readyAndLoadingCarryTheirOccupancyAndEveryOtherStateHasNone() {
        val loading = CoreEngineState.Loading(CoreModelRefKind.FILE, "/x.gguf", busy = true, queued = 3)

        assertEquals(Occupancy(busy = true, queued = 3), loading.occupancy())
        assertEquals(Occupancy(busy = true, queued = 2), CoreEngineState.Ready(coreModel, true, 2).occupancy())
        assertEquals(Occupancy(busy = false, queued = 0), CoreEngineState.Idle.occupancy())
    }

    @Test
    fun aClosedCoreIsIdleBecauseThePublicStateHasNoClosed() {
        assertEquals(EngineState.Idle, CoreEngineState.Closed.toPublic())
    }

    @Test
    fun aFailureThatIsATurboLLMExceptionIsCarriedIntoFailed() {
        val state = failed(CoreFailureCode.ENGINE_FAILURE, "engine broke").toPublic() as EngineState.Failed

        assertEquals(ModelRef.Installed("m"), state.model)
        assertTrue(state.error is TurboLLMException.EngineFailure)
        assertEquals("engine broke", state.error.message)
    }

    @Test
    fun failedStatesWhoseFailureIsNotATurboLLMExceptionBecomeModelLoadFailed() {
        listOf(CoreFailureCode.CANCELLED, CoreFailureCode.CLOSED).forEach { code ->
            val state = failed(code, "the detail").toPublic() as EngineState.Failed

            assertTrue(code.name, state.error is TurboLLMException.ModelLoadFailed)
            assertEquals(code.name, "the detail", state.error.message)
        }
    }

    @Test
    fun loadTargetMapsToTheCoreTarget() {
        val path = File("/models/m.gguf")
        val target = LoadTarget(
            ref = ModelRef.File("/models/m.gguf"), id = "m", format = ModelFormat.GGUF, path = path,
            contextSize = 1024, threads = null, backend = Backend.GPU, engine = EngineId("llama.cpp-cpu"),
        )

        val core = target.toCore()

        assertEquals(CoreModelRefKind.FILE, core.refKind)
        assertEquals("/models/m.gguf", core.refValue)
        assertEquals("m", core.id)
        assertEquals(path.path, core.path)
        assertEquals(CoreModelFormat.GGUF, core.format)
        assertEquals("llama.cpp-cpu", core.engineId)
        assertEquals(1024, core.contextSize)
        assertNull(core.threads)
        assertEquals(CoreBackend.GPU, core.backend)
    }

    @Test
    fun generationEventsAreStartedOrAnEngineEvent() {
        val engine = CoreEngineEvent.Text("hi")
        val events: List<GenerationEvent> = listOf(GenerationEvent.Started, GenerationEvent.Engine(engine))

        assertEquals(engine, (events[1] as GenerationEvent.Engine).event)
    }
}