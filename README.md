
# PREPROD-only Solr checks (Playwright)

- Base URL and credentials are hardcoded for PREPROD (https://preprod.wvi.org, user: wvi / pass: apple).
- Suite contains 10 extra Solr-oriented tests with soft assertions and warnings to avoid false negatives.

## Run
```bash
npm i
npx playwright install
npm test
npm run report
```
