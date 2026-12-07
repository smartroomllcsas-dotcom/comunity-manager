'use client'

import Script from 'next/script'

export default function FacebookSDK() {
  const appId = process.env.NEXT_PUBLIC_META_APP_ID || process.env.NEXT_PUBLIC_FACEBOOK_APP_ID
  if (!appId) return null

  return (
    <>
      <div id="fb-root" />
      <Script id="fb-init" strategy="afterInteractive">
        {`
          window.fbAsyncInit = function() {
            FB.init({
              appId      : '${appId}',
              cookie     : true,
              xfbml      : true,
              version    : 'v21.0'
            });
            FB.AppEvents.logPageView();
          };
        `}
      </Script>
      {/* A-7: SRI no es viable — Meta actualiza sdk.js in-place (sin versionar),
          un hash fijo rompería el SDK en cada release. Mitigación: CSP con
          script-src limitado a connect.facebook.net + crossOrigin anonymous. */}
      <Script
        id="facebook-jssdk"
        src="https://connect.facebook.net/en_US/sdk.js"
        strategy="afterInteractive"
        crossOrigin="anonymous"
      />
    </>
  )
}
