export function loginPage(error = false) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in · Fiverr Account Manager</title>
  <link rel="stylesheet" href="/login.css">
</head>
<body>
  <main>
    <p class="brand">Fiverr Account Manager</p>
    <h1>Sign in</h1>
    <p>Open your private workspace on this computer.</p>
    ${error ? '<p class="error" role="alert">The username or password is incorrect.</p>' : ''}
    <form action="/login" method="post">
      <label for="username">Username</label>
      <input id="username" name="username" value="fiverr" autocomplete="username" spellcheck="false" required maxlength="64">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="128">
      <button type="submit">Sign in</button>
    </form>
    <p class="hint">Your password is in <code>data/dashboard-key</code> inside the project folder.</p>
  </main>
</body>
</html>`;
}
