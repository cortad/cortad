// Package auto turns Cortad on when it is imported, from the package that starts the server:
//
//	import _ "github.com/cortad/cortad/go/auto"
package auto

import cortad "github.com/cortad/cortad/go"

func init() { cortad.Start() }
