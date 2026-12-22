// Public base URL of this deployment, for links shown to people or put in
// emails (the quote link, photo-upload links, complaint notifications).
// Override per-environment with NEXT_PUBLIC_APP_URL; no trailing slash.
export const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? 'https://yourboats.squeakycleanboats.com'
