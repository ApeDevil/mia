# SPDX-License-Identifier: GPL-3.0-or-later
# Faust build targets for Mia's libfaust (container/build-libfaust): the static library only.
set ( INCLUDE_EXECUTABLE  OFF CACHE STRING "" FORCE )
set ( INCLUDE_STATIC      ON  CACHE STRING "" FORCE )
set ( INCLUDE_DYNAMIC     OFF CACHE STRING "" FORCE )
set ( INCLUDE_OSC         OFF CACHE STRING "" FORCE )
set ( INCLUDE_HTTP        OFF CACHE STRING "" FORCE )
set ( OSCDYNAMIC          OFF CACHE STRING "" FORCE )
set ( HTTPDYNAMIC         OFF CACHE STRING "" FORCE )
set ( INCLUDE_ITP         OFF CACHE STRING "" FORCE )
set ( ITPDYNAMIC          OFF CACHE STRING "" FORCE )
set ( INCLUDE_EMCC        OFF CACHE STRING "" FORCE )
set ( INCLUDE_WASM_GLUE   OFF CACHE STRING "" FORCE )
set ( INCLUDE_LLVM_STATIC_IN_ARCHIVE OFF CACHE STRING "" FORCE )  # Mia links the LLVM archives itself
