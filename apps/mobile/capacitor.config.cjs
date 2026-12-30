const config = {
  appId: 'cloud.eventledger.mobile',
  appName: 'EventLedger',
  webDir: '../web/out',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      backgroundColor: '#0F172A',
      showSpinner: true,
      spinnerColor: '#D4AF37',
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

module.exports = config;