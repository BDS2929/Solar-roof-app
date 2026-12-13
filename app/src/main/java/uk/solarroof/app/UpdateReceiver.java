package uk.solarroof.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

/** Gets the result of an update install from Android's package installer (see Updater). */
public class UpdateReceiver extends BroadcastReceiver {
    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context c, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        int build = intent.getIntExtra("build", 0);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // Android wants the user to confirm: show its "Update this app?" screen
            Intent confirm = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : (Intent) intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm == null) return;
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                c.startActivity(confirm);
            } catch (Throwable t) {
                Updater.toast(c, "Couldn't show the update screen: " + t.getMessage());
            }
        } else if (status == PackageInstaller.STATUS_SUCCESS) {
            c.getSharedPreferences(Updater.PREFS, Context.MODE_PRIVATE).edit().remove(Updater.FAILED_BUILD).apply();
        } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            Updater.toast(c, "Update cancelled. It will be offered again next time you open the app.");
        } else {
            // Don't retry this build every time the app opens; Settings > Check for updates still can
            c.getSharedPreferences(Updater.PREFS, Context.MODE_PRIVATE).edit().putInt(Updater.FAILED_BUILD, build).apply();
            String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            Updater.toast(c, "The update could not be installed" + (msg != null && !msg.isEmpty() ? ": " + msg : "."));
        }
    }
}
