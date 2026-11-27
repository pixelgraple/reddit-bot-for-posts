# Publishing to GitHub

This folder is prepared as a source repository. It includes the extension, documentation, an MIT license, tests, and a GitHub Actions workflow. It does not include model weights or a browser profile.

Before publishing, review the files and confirm that no personal reference, question backup, screenshots of private data, cookies, passwords, or other private information has been added. `.gitignore` helps with common filenames but cannot catch everything.

## Upload through the GitHub website

1. Sign in to GitHub and create a new repository named `reddit-bot-for-posts`. Choose the visibility you want. Since this folder already has a README and license, do not initialize the new repository with additional ones.
2. If you received a ZIP, extract it first. Open the extracted `reddit-bot-for-posts` folder.
3. Upload **the contents of that folder** to the empty repository, rather than uploading the ZIP as a single file. Include `.github`, `.gitignore`, and `.gitattributes`; file managers may hide names beginning with a dot. On many Linux desktops, **Ctrl+H** shows hidden files.
4. Commit the uploaded files using GitHub's interface. Confirm that GitHub displays the README on the repository home page and that the `extension` and `docs` folders are present.

## Or publish using Git

Create an empty repository on GitHub first. From this folder, run the commands below, replacing the example remote with the URL of **your** repository:

```sh
git init -b main
git add .
git status
git commit -m "Initial release"
git remote add origin https://github.com/YOUR-USERNAME/reddit-bot-for-posts.git
git push -u origin main
```

Git may ask you to configure an author name and email before the first commit and to authenticate with GitHub before pushing. Use your own GitHub authentication method; do not place credentials in the repository. Review `git status` before committing.
