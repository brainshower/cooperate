# Extraction fixtures

`password-required.pdf` was generated specifically for Cate's tests from synthetic content (`Encrypted negotiation`) using PDF Standard Security handler version 1, revision 2, 40-bit RC4. It contains no third-party document content. Reader password: `reader-secret`; owner password: `owner-secret`. This obsolete cipher is used only to exercise password-required parsing, never to secure application data. The test verifies its content with the reader password as a validity control.

`workspace-two-pages.pdf` is the independent two-page fixture used by the workspace search integration tests.
