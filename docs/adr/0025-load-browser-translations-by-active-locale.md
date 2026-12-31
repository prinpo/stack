# Load browser translations by active locale

Load the [source dictionary](0027-use-general-translation-for-i18n.md) and fetch target locales on demand. Load before switching, update the provider in place to preserve React state and save only successful choices.

With locale prefixes, the URL wins. Prefix every locale, including the default. Preserve the path, query and fragment on switch. Unprefixed deep links use the default locale. Unsupported prefixes return 404. Without prefixes prefer saved choice, then browser preferences, then default.

Send the active locale in `Accept-Language`. Resolve per request with the app default as fallback.
