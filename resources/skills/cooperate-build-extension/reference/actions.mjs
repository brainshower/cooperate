export default {
  async 'list-books'(_input, { book }) {
    return { result: await book.read() }
  },
}
