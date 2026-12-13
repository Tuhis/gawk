package fi.ioio.gawk.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.media.app.NotificationCompat.MediaStyle
import fi.ioio.gawk.R

/**
 * Background audio while watching (docs/99 D17): a foreground service of
 * type `mediaPlayback` with a media session, so the stream's sound carries
 * on with the screen locked and the session shows in the system's media
 * controls. The player starts it while it plays and stops it when the
 * player closes. It holds no media of its own: the Rust viewer plays.
 */
class PlaybackService : Service() {
    private var session: MediaSessionCompat? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val title = intent?.getStringExtra(EXTRA_TITLE) ?: "gawk"
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Watching", NotificationManager.IMPORTANCE_LOW))
        val s = session ?: MediaSessionCompat(this, "gawk").also {
            // D17's remote stop (the notification, a headset, the system's
            // media controls): the player closes, which stops this.
            it.setCallback(object : MediaSessionCompat.Callback() {
                override fun onStop() {
                    onStop?.invoke()
                }
            })
            session = it
        }
        s.setMetadata(MediaMetadataCompat.Builder().putString(MediaMetadataCompat.METADATA_KEY_TITLE, title).build())
        s.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setState(PlaybackStateCompat.STATE_PLAYING, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1f)
                .setActions(PlaybackStateCompat.ACTION_STOP)
                .build(),
        )
        s.isActive = true
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, PlayerActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val n: Notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_gawk)
            .setContentTitle(title)
            .setContentText("Watching")
            .setContentIntent(open)
            .setOngoing(true)
            .setStyle(MediaStyle().setMediaSession(s.sessionToken))
            .build()
        ServiceCompat.startForeground(this, NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        session?.release()
        session = null
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "playback"
        private const val NOTIFICATION_ID = 2
        private const val EXTRA_TITLE = "title"
        private const val ACTION_STOP = "fi.ioio.gawk.playback.STOP"

        private val owners = java.util.concurrent.atomic.AtomicInteger()

        /** A token no other player in this process has had. */
        fun newOwner(): Int = owners.incrementAndGet()

        /** The player that started the service last, and how it closes. */
        @Volatile private var owner: Int? = null
        @Volatile private var onStop: (() -> Unit)? = null

        fun start(context: Context, title: String, owner: Int, stop: () -> Unit) {
            this.owner = owner
            onStop = stop
            context.startForegroundService(Intent(context, PlaybackService::class.java).putExtra(EXTRA_TITLE, title))
        }

        /** Stops the service if [owner] still owns it. */
        fun stop(context: Context, owner: Int) {
            if (this.owner != owner) return
            this.owner = null
            onStop = null
            context.stopService(Intent(context, PlaybackService::class.java))
        }
    }
}
