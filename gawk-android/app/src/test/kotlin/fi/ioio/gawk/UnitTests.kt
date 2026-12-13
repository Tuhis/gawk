package fi.ioio.gawk

import androidx.compose.ui.graphics.Color
import fi.ioio.gawk.broadcast.floatBytes
import fi.ioio.gawk.ui.css
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class UnitTests {
    /** docs/99 D19: the tokens are written as their sources write them. */
    @Test
    fun cssColoursParseEveryFormTheTokenSourcesUse() {
        assertEquals(Color(0x0a, 0x0b, 0x0d), css("#0a0b0d"))
        assertEquals(Color(0xe5, 0x48, 0x4d, 0x24), css("#e5484d24"))
        assertEquals(Color(107, 138, 254, (0.14f * 255).toInt()), css("rgba(107, 138, 254, 0.14)"))
    }

    /** D12: what `pushAudio` takes, little-endian float bytes, and only the samples read. */
    @Test
    fun pcmCrossesAsLittleEndianFloats() {
        val bytes = floatBytes(floatArrayOf(0.5f, -1f, 9f), 2)
        assertArrayEquals(
            byteArrayOf(0, 0, 0, 0x3f, 0, 0, 0x80.toByte(), 0xbf.toByte()),
            bytes,
        )
    }
}
