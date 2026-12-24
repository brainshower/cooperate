// macOS operations Node's fs API does not expose. Each command receives paths as
// argv entries. File descriptors bind metadata operations to the opened files.
#import <Foundation/Foundation.h>
#include <copyfile.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/attr.h>
#include <sys/mount.h>
#include <sys/fsgetpath.h>
#include <sys/stat.h>
#include <sys/xattr.h>
#include <unistd.h>

static int fail(const char *operation) {
    perror(operation);
    return 1;
}

static int flushFile(int fd) {
    if (fcntl(fd, F_FULLFSYNC) == 0) return 0;
    int error = errno;
    struct statfs volume;
    if ((error == ENOTSUP || error == EINVAL || error == ENOTTY)
        && fstatfs(fd, &volume) == 0 && !(volume.f_flags & MNT_LOCAL)) {
        return fsync(fd);
    }
    errno = error;
    return -1;
}

// Each part of a file's metadata that couldn't be kept is reported on its own
// "keep:<part>" line, so the app can name it. Every part is tried before failing.
static void cannotKeep(const char *part, const char *operation) {
    int error = errno;
    fprintf(stderr, "keep:%s\n%s: %s\n", part, operation, strerror(error));
}

// Only the flags a user sets for themselves; system and immutable flags are left alone.
static const uint32_t KEPT_FLAGS = UF_NODUMP | UF_OPAQUE | UF_HIDDEN;

static int keepFlags(int fd, uint32_t wanted) {
    struct stat info;
    if (fstat(fd, &info) != 0) return -1;
    uint32_t flags = (info.st_flags & ~KEPT_FLAGS) | (wanted & KEPT_FLAGS);
    return flags == info.st_flags ? 0 : fchflags(fd, flags);
}

// Sets the creation date and checks the file system kept it exactly.
static int keepCreationDate(int fd, struct timespec birth) {
    struct attrlist attrs = { .bitmapcount = ATTR_BIT_MAP_COUNT, .commonattr = ATTR_CMN_CRTIME };
    if (fsetattrlist(fd, &attrs, &birth, sizeof(birth), 0) != 0) {
        cannotKeep("creation-date", "set creation date");
        return 1;
    }
    struct stat copied;
    if (fstat(fd, &copied) != 0) {
        cannotKeep("creation-date", "check creation date");
        return 1;
    }
    if (copied.st_birthtimespec.tv_sec != birth.tv_sec || copied.st_birthtimespec.tv_nsec != birth.tv_nsec) {
        fprintf(stderr, "exact-creation-date\nThe file system cannot preserve the exact creation date.\n");
        return 1;
    }
    return 0;
}

static int prepare(const char *original, const char *copy) {
    int src = open(original, O_RDONLY | O_NOFOLLOW);
    if (src < 0) return fail("open source");
    int dst = open(copy, O_RDWR | O_NOFOLLOW);
    if (dst < 0) return fail("open copy");
    struct stat info, copied;
    if (fstat(src, &info) != 0) return fail("read source metadata");
    if (fstat(dst, &copied) != 0) return fail("read copy metadata");
    int failed = 0;
    if (fcopyfile(src, dst, NULL, COPYFILE_XATTR) != 0) { cannotKeep("xattrs", "copy extended attributes"); failed = 1; }
    if (fcopyfile(src, dst, NULL, COPYFILE_ACL) != 0) { cannotKeep("permissions", "copy access permissions"); failed = 1; }
    // Before the mode: changing the owner or group clears set-user-ID and set-group-ID.
    if (copied.st_uid != info.st_uid && fchown(dst, info.st_uid, (gid_t)-1) != 0) { cannotKeep("owner", "keep owner"); failed = 1; }
    if (copied.st_gid != info.st_gid && fchown(dst, (uid_t)-1, info.st_gid) != 0) { cannotKeep("group", "keep group"); failed = 1; }
    if (fchmod(dst, info.st_mode & 07777) != 0) { cannotKeep("permissions", "keep permissions"); failed = 1; }
    if (keepFlags(dst, info.st_flags) != 0) { cannotKeep("flags", "keep flags"); failed = 1; }
    failed |= keepCreationDate(dst, info.st_birthtimespec);
    if (failed) return 1;
    if (flushFile(dst) != 0) { fprintf(stderr, "flush\nflush checked copy: %s\n", strerror(errno)); return 1; }
    return close(dst) == 0 ? 0 : fail("close copy");
}

// What a file had, so a file rebuilt after being removed outside the Trash gets it back.
static int readMetadata(const char *path) {
    int fd = open(path, O_RDONLY | O_NOFOLLOW);
    if (fd < 0) return fail("open file");
    struct stat info;
    if (fstat(fd, &info) != 0) return fail("read metadata");
    NSMutableDictionary *xattrs = [NSMutableDictionary dictionary];
    ssize_t size = flistxattr(fd, NULL, 0, 0);
    if (size < 0 && errno != ENOTSUP) return fail("list extended attributes");
    if (size > 0) {
        NSMutableData *names = [NSMutableData dataWithLength:(NSUInteger)size];
        size = flistxattr(fd, names.mutableBytes, (size_t)size, 0);
        if (size < 0) return fail("list extended attributes");
        for (const char *name = names.bytes; name < (const char *)names.bytes + size; name += strlen(name) + 1) {
            ssize_t length = fgetxattr(fd, name, NULL, 0, 0, 0);
            if (length < 0) return fail("read extended attribute");
            NSMutableData *value = [NSMutableData dataWithLength:(NSUInteger)length];
            if (length > 0 && fgetxattr(fd, name, value.mutableBytes, (size_t)length, 0, 0) != length)
                return fail("read extended attribute");
            NSString *key = [NSString stringWithUTF8String:name];
            if (key) xattrs[key] = [value base64EncodedStringWithOptions:0];
        }
    }
    NSDictionary *metadata = @{
        @"mode": @(info.st_mode & 07777),
        @"flags": @(info.st_flags & KEPT_FLAGS),
        @"birth": @[@(info.st_birthtimespec.tv_sec), @(info.st_birthtimespec.tv_nsec)],
        @"xattrs": xattrs,
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:metadata options:0 error:NULL];
    if (!json) return 1;
    fwrite(json.bytes, 1, json.length, stdout);
    close(fd);
    return 0;
}

// Applies captured metadata (JSON on stdin) to a copy before it's put in place.
static int writeMetadata(const char *path) {
    NSData *input = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
    id metadata = input ? [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL] : nil;
    if (![metadata isKindOfClass:[NSDictionary class]] || ![metadata[@"mode"] isKindOfClass:[NSNumber class]]) {
        fprintf(stderr, "The saved metadata is not readable.\n");
        return 2;
    }
    int fd = open(path, O_RDWR | O_NOFOLLOW);
    if (fd < 0) return fail("open copy");
    int failed = 0;
    NSDictionary *xattrs = metadata[@"xattrs"];
    if ([xattrs isKindOfClass:[NSDictionary class]]) {
        for (NSString *name in xattrs) {
            NSData *value = [xattrs[name] isKindOfClass:[NSString class]]
                ? [[NSData alloc] initWithBase64EncodedString:xattrs[name] options:0] : nil;
            if (![name isKindOfClass:[NSString class]] || !value
                || fsetxattr(fd, name.UTF8String, value.bytes, value.length, 0, 0) != 0) {
                cannotKeep("xattrs", "set extended attribute");
                failed = 1;
            }
        }
    }
    // A saved mode never grants set-user-ID, set-group-ID or sticky bits.
    if (fchmod(fd, [metadata[@"mode"] unsignedShortValue] & 0777) != 0) { cannotKeep("permissions", "set permissions"); failed = 1; }
    if ([metadata[@"flags"] isKindOfClass:[NSNumber class]] && keepFlags(fd, [metadata[@"flags"] unsignedIntValue]) != 0) {
        cannotKeep("flags", "set flags");
        failed = 1;
    }
    NSArray *birth = metadata[@"birth"];
    if ([birth isKindOfClass:[NSArray class]] && birth.count == 2
        && [birth[0] isKindOfClass:[NSNumber class]] && [birth[1] isKindOfClass:[NSNumber class]]) {
        struct timespec when = { .tv_sec = [birth[0] longValue], .tv_nsec = [birth[1] longValue] };
        failed |= keepCreationDate(fd, when);
    }
    if (failed) return 1;
    return close(fd) == 0 ? 0 : fail("close copy");
}

// A file a cloud service (any File Provider: iCloud Drive, Google Drive, OneDrive, Dropbox)
// keeps only as a placeholder. lstat never downloads it.
static int dataless(const char *path) {
    struct stat info;
    if (lstat(path, &info) != 0) return fail("read metadata");
    fputs((info.st_flags & SF_DATALESS) ? "dataless" : "present", stdout);
    return 0;
}

// Reading a placeholder asks its File Provider for the contents; this process waits for them,
// so the app never blocks on the download.
static int download(const char *path) {
    int fd = open(path, O_RDONLY | O_NOFOLLOW);
    if (fd < 0) return fail("open file");
    static char buffer[1 << 16];
    ssize_t got;
    while ((got = read(fd, buffer, sizeof buffer)) > 0) {}
    close(fd);
    return got < 0 ? fail("read file") : 0;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 4 && strcmp(argv[1], "prepare") == 0) return prepare(argv[2], argv[3]);
        // A file or a folder: after a rename the folder is flushed fully as well.
        if (argc == 3 && strcmp(argv[1], "flush") == 0) {
            int fd = open(argv[2], O_RDONLY | O_NOFOLLOW);
            if (fd < 0 || flushFile(fd) != 0) return fail("flush");
            return 0;
        }
        if (argc == 3 && strcmp(argv[1], "read-metadata") == 0) return readMetadata(argv[2]);
        if (argc == 3 && strcmp(argv[1], "dataless") == 0) return dataless(argv[2]);
        if (argc == 3 && strcmp(argv[1], "download") == 0) return download(argv[2]);
        if (argc == 3 && strcmp(argv[1], "write-metadata") == 0) return writeMetadata(argv[2]);
        if (argc != 3 && argc != 5) return 2;
        NSString *value = [NSString stringWithUTF8String:argv[2]];
        NSError *error = nil;
        if (argc == 3 && strcmp(argv[1], "trash-directory") == 0) {
            NSURL *file = [NSURL fileURLWithPath:value];
            NSURL *folder = [[NSFileManager defaultManager] URLForDirectory:NSTrashDirectory
                inDomain:NSUserDomainMask appropriateForURL:file create:YES error:&error];
            if (!folder) { fprintf(stderr, "%s\n", error.localizedDescription.UTF8String); return 1; }
            fputs(folder.path.fileSystemRepresentation, stdout);
            return 0;
        }
        if (argc == 3 && strcmp(argv[1], "bookmark") == 0) {
            NSData *data = [[NSURL fileURLWithPath:value] bookmarkDataWithOptions:0
                includingResourceValuesForKeys:nil relativeToURL:nil error:&error];
            if (data) {
                fputs([[data base64EncodedStringWithOptions:0] UTF8String], stdout);
                return 0;
            }
        } else if (argc == 5 && strcmp(argv[1], "resolve") == 0) {
            NSData *data = [[NSData alloc] initWithBase64EncodedString:value options:0];
            if (!data) return 1;
            NSURL *url = [NSURL URLByResolvingBookmarkData:data
                options:NSURLBookmarkResolutionWithoutUI | NSURLBookmarkResolutionWithoutMounting
                relativeToURL:nil bookmarkDataIsStale:NULL error:&error];
            if (url && url.isFileURL) {
                // Bookmarks can resolve by path even if a new file now has the
                // original name. Prefer the original inode on the same volume.
                uint64_t inode = strtoull(argv[4], NULL, 10);
                dev_t device = (dev_t)strtoull(argv[3], NULL, 10);
                struct statfs volume;
                struct stat info;
                char candidate[PATH_MAX];
                const char *path = url.fileSystemRepresentation;
                if (stat(path, &info) != 0 || info.st_dev != device || info.st_ino != inode) {
                    if (statfs(url.URLByDeletingLastPathComponent.fileSystemRepresentation, &volume) != 0
                        || fsgetpath(candidate, sizeof(candidate), &volume.f_fsid, inode) <= 0
                        || stat(candidate, &info) != 0 || info.st_dev != device || info.st_ino != inode)
                        return 1;
                    path = candidate;
                }
                fputs(path, stdout);
                return 0;
            }
        } else return 2;
        if (error) fprintf(stderr, "%s\n", error.localizedDescription.UTF8String);
        return 1;
    }
}
