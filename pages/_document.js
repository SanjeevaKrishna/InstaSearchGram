import { Html, Head, Main, NextScript } from 'next/document'

export default function Document(props) {
  const page = props?.__NEXT_DATA__?.page || ''
  const isAdmin = page.startsWith('/admin')

  return (
    <Html lang="en">
      <Head />
      <body>
        <Main />
        <NextScript />
        {!isAdmin && (
          <>
            <script
              type="text/javascript"
              dangerouslySetInnerHTML={{
                __html: 'var infolinks_pid = 3450238;\nvar infolinks_wsid = 0;'
              }}
            />
            {/* eslint-disable-next-line @next/next/no-sync-scripts */}
            <script
              type="text/javascript"
              src="https://resources.infolinks.com/js/infolinks_main.js"
            />
          </>
        )}
      </body>
    </Html>
  )
}
