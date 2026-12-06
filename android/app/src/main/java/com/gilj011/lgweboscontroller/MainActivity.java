package com.gilj011.lgweboscontroller;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LGWebOSPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
