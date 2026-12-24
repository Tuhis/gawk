package fi.ioio.gawk.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fi.ioio.gawk.data.AppSettings
import fi.ioio.gawk.data.Safety
import fi.ioio.gawk.data.hostOf
import fi.ioio.gawk.player.PlayerActivity
import kotlinx.coroutines.launch
import uniffi.gawk_client.isDefaultRelay
import uniffi.gawk_client.parseRoomInput

/**
 * The Watch tab (docs/70 W1, D4; docs/99 D19): one code box for broadcasts
 * and rooms alike. What a code is, the room session answers
 * ([JoinResolver]): a room opens the room view, anything else the player.
 */
@Composable
fun WatchScreen(settings: AppSettings) {
    val context = LocalContext.current
    val prefs by settings.prefs.collectAsState()
    var input by remember { mutableStateOf("") }
    var looking by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun lookUp(code: String) {
        looking = true
        scope.launch {
            val target = JoinResolver.resolve(prefs.relay, code, prefs.nickname, prefs.insecure, settings.server(prefs.relay).certHashes)
            looking = false
            when (target) {
                JoinTarget.Room -> PlayerActivity.room(context, code)
                JoinTarget.Broadcast -> PlayerActivity.watch(context, code)
            }
        }
    }

    fun join() {
        val code = parseRoomInput(input)?.code ?: return
        // R100 (docs/103 D20): the community rules before the first watch.
        Safety.gate { lookUp(code) }
    }

    Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Watch", color = Tokens.text, fontSize = 28.sp)
        if (!isDefaultRelay(prefs.relay)) {
            Banner(BannerKind.Info, "Server ${hostOf(prefs.relay)}")
        }
        Card {
            Text("Join a stream", color = Tokens.text, fontSize = 17.sp)
            OutlinedTextField(
                value = input,
                onValueChange = { input = it },
                placeholder = { Text("Code") },
                singleLine = true,
                textStyle = Tokens.codeBox.copy(fontSize = 22.sp),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { join() }),
                modifier = Modifier.fillMaxWidth().testTag("watch.code"),
            )
            Text("Type the code you were sent. Room codes work here too.", color = Tokens.muted, fontSize = 13.sp)
            PrimaryButton(
                if (looking) "Looking up…" else "Join",
                onClick = ::join,
                enabled = !looking && parseRoomInput(input) != null,
                modifier = Modifier.testTag("watch.join"),
            )
        }
    }
}
