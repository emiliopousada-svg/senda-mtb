package com.emiliopousada.sendamtb;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.IntentSender;
import android.os.Build;
import android.os.Bundle;

public final class LocationSettingsResolutionActivity extends Activity {
    static final String EXTRA_RESOLUTION = "location_settings_resolution";
    private static final int RESOLUTION_REQUEST_CODE = 7012;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) return;

        PendingIntent resolution = getResolutionIntent();
        if (resolution == null) {
            setResult(Activity.RESULT_CANCELED);
            finish();
            return;
        }

        try {
            startIntentSenderForResult(
                    resolution.getIntentSender(),
                    RESOLUTION_REQUEST_CODE,
                    null,
                    0,
                    0,
                    0);
        } catch (IntentSender.SendIntentException error) {
            setResult(Activity.RESULT_CANCELED);
            finish();
        }
    }

    @SuppressWarnings("deprecation")
    private PendingIntent getResolutionIntent() {
        Intent intent = getIntent();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(EXTRA_RESOLUTION, PendingIntent.class);
        }
        return intent.getParcelableExtra(EXTRA_RESOLUTION);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != RESOLUTION_REQUEST_CODE) return;
        setResult(resultCode, data);
        finish();
    }
}
