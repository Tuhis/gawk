package fi.ioio.gawk

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import fi.ioio.gawk.data.AppSettings
import fi.ioio.gawk.data.Safety
import fi.ioio.gawk.ui.AgreementDialog
import fi.ioio.gawk.ui.BlockDialog
import fi.ioio.gawk.ui.BlockRequest
import fi.ioio.gawk.ui.BlockedScreen
import fi.ioio.gawk.ui.GawkTheme
import fi.ioio.gawk.ui.ReportDialog
import fi.ioio.gawk.ui.ReportRequest
import fi.ioio.gawk.ui.SettingsScreen
import fi.ioio.gawk.ui.StreamSafetyMenu
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import uniffi.gawk_client.ReportCategory
import uniffi.gawk_client.ReportException
import uniffi.gawk_client.ReportSubject
import uniffi.gawk_client.SafetyStore

/**
 * R100 RB7 (docs/103 §5.4–§5.8): Report and Block sheets, Report's absence
 * without the identity's bit, the agreement (once, again on a new rules
 * version, Not now keeps the user out), Settings' Blocked, Contact and
 * Community rules. RB6's list, on Android.
 */
@RunWith(AndroidJUnit4::class)
class SafetyUiTest {
    @get:Rule val compose = createComposeRule()

    private val relay = "https://relay.example:4433"

    @Before
    fun freshStore() = Safety.use(SafetyStore.inMemory())

    /** D20: shown before the first watch; Not now opens nothing; Agree runs it, once. */
    @Test
    fun theAgreementGatesTheFirstWatchOnce() {
        var opened = 0
        compose.setContent { GawkTheme { AgreementDialog() } }
        compose.runOnIdle { Safety.gate { opened++ } }
        compose.onNodeWithTag("rules.sheet").assertExists()
        compose.onNodeWithTag("rules.zeroTolerance")
            .assertTextEquals("There is no tolerance for objectionable content or abusive users.")
        compose.onNodeWithTag("rules.notNow").performClick()
        compose.onNodeWithTag("rules.sheet").assertDoesNotExist()
        assertEquals("Not now keeps the user out", 0, opened)

        compose.runOnIdle { Safety.gate { opened++ } }
        compose.onNodeWithTag("rules.agree").performClick()
        compose.onNodeWithTag("rules.sheet").assertDoesNotExist()
        assertEquals(1, opened)
        compose.runOnIdle { Safety.gate { opened++ } }
        compose.onNodeWithTag("rules.sheet").assertDoesNotExist()
        assertEquals("agreed once is enough", 2, opened)
    }

    /** D20: a store that agreed to an older rules version asks again. */
    @Test
    fun aNewRulesVersionAsksAgain() {
        val file = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "safety-old.json")
        file.writeText("{\"rulesAccepted\": 0}")
        Safety.use(SafetyStore.open(file.path))
        var opened = false
        compose.setContent { GawkTheme { AgreementDialog() } }
        compose.runOnIdle { Safety.gate { opened = true } }
        compose.onNodeWithTag("rules.sheet").assertExists()
        assertFalse(opened)
        file.delete()
    }

    /** §5.4: a category first, then Send; the thank-you offers Block. */
    @Test
    fun theReportSheetSendsAndOffersBlock() {
        var sent: Pair<ReportCategory, String>? = null
        var blocked = false
        val request = ReportRequest(
            ReportSubject.Stream, relay,
            send = { c, n -> sent = c to n },
            block = BlockRequest(relay, "") { blocked = true },
        )
        compose.setContent { GawkTheme { ReportDialog(request) {} } }
        compose.onNodeWithText("Report this stream").assertExists()
        compose.onNodeWithTag("report.send").assertIsNotEnabled()
        compose.onNodeWithTag("report.where").assertTextEquals("The operator of relay.example reviews reports.")
        compose.onNodeWithTag("report.category.Spam or scam").performClick()
        compose.onNodeWithTag("report.note").performTextInput("a scam link")
        compose.onNodeWithTag("report.send").assertIsEnabled().performClick()
        compose.waitUntil(5_000) { sent != null }
        compose.onNodeWithTag("report.thanks").assertExists()
        assertEquals(ReportCategory.SPAM to "a scam link", sent)
        compose.onNodeWithTag("report.block").performClick()
        compose.onNodeWithTag("block.confirm").performClick()
        assertTrue(blocked)
    }

    /** §5.4: no ack in time says it wasn't sent, with the contact. */
    @Test
    fun anUnackedReportSaysItWasNotSent() {
        val request = ReportRequest(ReportSubject.Stream, relay, send = { _, _ -> throw ReportException.NoAnswer() })
        compose.setContent { GawkTheme { ReportDialog(request) {} } }
        compose.onNodeWithTag("report.category.Something else").performClick()
        compose.onNodeWithTag("report.send").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("report.failed").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("report.failed")
            .assertTextEquals("This report couldn't be sent. Try again, or write to info@tuhismedia.fi.")
    }

    /** D19: without the identity's bit the menu has Block and no Report. */
    @Test
    fun reportIsAbsentWithoutTheBit() {
        compose.setContent { GawkTheme { StreamSafetyMenu("player", onReport = null, onBlock = {}) } }
        compose.onNodeWithTag("player.more").performClick()
        compose.onNodeWithTag("player.block").assertExists()
        compose.onNodeWithTag("player.report").assertDoesNotExist()
    }

    /** §5.6: Block's words, and the block lands in Settings › Blocked, where Unblock removes it. */
    @Test
    fun blockConfirmsAndIsListedUntilUnblocked() {
        val request = BlockRequest(relay, "Mika") { Safety.blockStream(relay, "K7XQ2M", "Mika", "qx7p2k") }
        var shown by mutableStateOf(true)
        compose.setContent {
            GawkTheme {
                if (shown) BlockDialog(request, close = { shown = false }) else BlockedScreen {}
            }
        }
        compose.onNodeWithText("You won't see or hear Mika in rooms on relay.example. They aren't told.").assertExists()
        compose.onNodeWithTag("block.confirm").performClick()
        compose.onNodeWithText("Mika").assertExists()
        assertTrue(Safety.isStreamBlocked(relay, "K7XQ2M"))
        val id = Safety.blocks.value.single().id
        compose.onNodeWithTag("blocked.unblock.$id").performClick()
        compose.onNodeWithText("You haven't blocked anyone.").assertExists()
        assertFalse(Safety.isStreamBlocked(relay, "K7XQ2M"))
    }

    /** §5.8: Settings has Blocked, Community rules and Contact. */
    @Test
    fun settingsHasBlockedRulesAndContact() {
        val settings = AppSettings.get(InstrumentationRegistry.getInstrumentation().targetContext)
        compose.setContent { GawkTheme { SettingsScreen(settings, null) {} } }
        compose.onNodeWithTag("settings.blocked").assertExists()
        compose.onNodeWithTag("settings.contact").assertExists()
        compose.onNodeWithText("info@tuhismedia.fi").assertExists()
        compose.onNodeWithTag("settings.rules").performScrollTo().performClick()
        compose.onNodeWithTag("rules.text").assertExists()
    }
}
