package com.hellolucky.qareceiver;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.TextView;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Locale;

// Separate test APK. No network, storage permissions, copied bytes or access to production URIs.
public final class ReadBackup extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView output = new TextView(this);
        output.setTextSize(18);
        output.setPadding(32, 120, 32, 0);
        setContentView(output);
        Intent request = getIntent();
        Uri uri = request.getParcelableExtra(Intent.EXTRA_STREAM);
        if (!Intent.ACTION_SEND.equals(request.getAction()) || uri == null ||
            !"content".equals(uri.getScheme()) ||
            !"com.hellolucky.localqa.rnshare.fileprovider".equals(uri.getAuthority()) ||
            uri.getLastPathSegment() == null ||
            !uri.getLastPathSegment().matches("hl-export-[0-9]+-[a-z0-9-]+[.]hlbackup")) {
            output.setText("Not a local QA export");
            return;
        }
        output.setText("Waiting to read");
        new Thread(() -> {
            try {
                // Exercise the interval after the chooser has already returned control to the sender.
                Thread.sleep(3000);
                MessageDigest hash = MessageDigest.getInstance("SHA-256");
                int total = 0;
                try (InputStream input = getContentResolver().openInputStream(uri)) {
                    byte[] buffer = new byte[4096];
                    for (int n; (n = input.read(buffer)) != -1;) {
                        total += n;
                        if (total > 1024 * 1024) throw new IllegalArgumentException("Unexpected test size");
                        hash.update(buffer, 0, n);
                    }
                }
                StringBuilder hex = new StringBuilder();
                for (byte b : hash.digest()) hex.append(String.format(Locale.ROOT, "%02x", b & 255));
                String result = "Read after 3s: " + total + " bytes SHA256 " + hex;
                runOnUiThread(() -> output.setText(result));
            } catch (Exception e) {
                String error = "Read failed " + e.getClass().getSimpleName();
                runOnUiThread(() -> output.setText(error));
            }
        }).start();
    }
}
