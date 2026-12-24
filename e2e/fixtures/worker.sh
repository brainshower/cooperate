#!/bin/sh
# A real terminal-hosted worker. The task arrives as one shell-quoted argument.
exec "$1" "$2" "$3" "$4" "$5"
